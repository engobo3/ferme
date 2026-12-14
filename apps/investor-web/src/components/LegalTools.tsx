"use client";
import React, { useState, useEffect } from 'react';
import { collection, onSnapshot, query } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { useI18n } from '@diaspora-trust/shared-ui';
import SurveyImporter from './SurveyImporter';
import { db, functions } from '../lib/firebase';
import { useAppT, type AppStringKey } from '../lib/i18n';

/** Same wording as the server deed (functions/src/callable/generate-deed.ts). */
const DEED_DISCLAIMER = 'PRE-CADASTRAL CLAIM - REVENDICATION PRE-CADASTRALE. NOT A TITLE DEED.';

/**
 * Server error codes for which a locally generated file is still honest
 * (the function could not be reached). The web SDK reports network failures
 * as `internal`. Anything else (no measurement, task not found, permission…)
 * is shown to the user instead.
 */
const LOCAL_FALLBACK_CODES = ['unavailable', 'deadline-exceeded', 'internal'];

/** Error carrying an i18n key for the inline deed error. */
class DeedError extends Error {
    constructor(public key: AppStringKey, public params?: Record<string, string | number>) {
        super(key);
    }
}

/** Validate [lng, lat] positions and return a closed ring, or null if it is not a usable polygon. */
function toClosedRing(raw: any): number[][] | null {
    if (!Array.isArray(raw)) return null;
    const ring: number[][] = [];
    for (const c of raw) {
        const lng = Array.isArray(c) ? c[0] : NaN;
        const lat = Array.isArray(c) ? c[1] : NaN;
        if (
            typeof lng !== 'number' || typeof lat !== 'number' ||
            !Number.isFinite(lng) || !Number.isFinite(lat) ||
            lng < -180 || lng > 180 || lat < -90 || lat > 90
        ) {
            return null;
        }
        ring.push([lng, lat]);
    }
    if (new Set(ring.map(c => `${c[0]},${c[1]}`)).size < 3) return null;
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) {
        ring.push([first[0], first[1]]);
    }
    return ring;
}

/** Build the local (fallback) deed geometry. `walked` is false when only an imported boundary exists. */
function buildLocalGeometry(task: any): { geometry: any; walked: boolean } {
    if (task.geojson) {
        let parsed: any = task.geojson;
        if (typeof parsed === 'string') {
            try {
                parsed = JSON.parse(parsed);
            } catch {
                throw new DeedError('legal.deedBadGeojson');
            }
        }
        // A stored Feature (string or object) carries the shape in `.geometry`.
        const geometry = parsed?.type === 'Feature' || parsed?.geometry ? parsed.geometry : parsed;
        if (geometry?.type !== 'Polygon' || !Array.isArray(geometry.coordinates)) {
            throw new DeedError('legal.deedBadGeojson');
        }
        const ring = toClosedRing(geometry.coordinates[0]);
        if (!ring) throw new DeedError('legal.deedInvalidBoundary');
        return {
            geometry: { type: 'Polygon', coordinates: [ring, ...geometry.coordinates.slice(1)] },
            walked: true,
        };
    }

    // An empty realityBoundary means "not walked yet": use the imported target instead.
    const walked = Array.isArray(task.realityBoundary) && task.realityBoundary.length > 0;
    const points: any[] = walked
        ? task.realityBoundary
        : (Array.isArray(task.targetBoundary) ? task.targetBoundary : []);
    const ring = toClosedRing(points.map((p: any) => [p?.longitude, p?.latitude]));
    if (!ring) throw new DeedError('legal.deedInvalidBoundary');
    return { geometry: { type: 'Polygon', coordinates: [ring] }, walked };
}

export default function LegalTools({ userId }: { userId: string }) {
    const { locale } = useI18n();
    const { ta } = useAppT();
    const [activeTab, setActiveTab] = useState<'vault' | 'import' | 'deeds'>('vault');
    const [measuredTasks, setMeasuredTasks] = useState<any[]>([]);
    const [generatingId, setGeneratingId] = useState<string | null>(null);
    const [deedError, setDeedError] = useState<{ taskId: string; text: string } | null>(null);

    const dateLocale = locale === 'fr' ? 'fr-FR' : 'en-US';

    useEffect(() => {
        const unsub = onSnapshot(query(collection(db, 'tasks')), (snap) => {
            const list = snap.docs
                .map(d => ({ id: d.id, ...d.data() }))
                .filter((t: any) => t.geojson || (Array.isArray(t.realityBoundary) && t.realityBoundary.length > 2) || (Array.isArray(t.targetBoundary) && t.targetBoundary.length > 2));
            setMeasuredTasks(list);
        });
        return () => unsub();
    }, []);

    const handleDownloadDeed = async (task: any) => {
        setGeneratingId(task.id);
        setDeedError(null);
        try {
            let deedData: any = null;
            if (task.geojson) {
                try {
                    const generateDeed = httpsCallable(functions, 'generateDigitalDeed');
                    const res = await generateDeed({ taskId: task.id });
                    // The function returns the FeatureCollection directly; tolerate a { deedData } wrapper.
                    const payload = res.data as any;
                    if (payload?.type === 'FeatureCollection') {
                        deedData = payload;
                    } else if (payload?.deedData?.type === 'FeatureCollection') {
                        deedData = payload.deedData;
                    } else {
                        throw new DeedError('legal.deedBadResponse');
                    }
                } catch (err: any) {
                    if (err instanceof DeedError) throw err;
                    const code = String(err?.code ?? '').replace(/^functions\//, '');
                    if (!LOCAL_FALLBACK_CODES.includes(code)) {
                        throw new DeedError('legal.deedServerError', { message: err?.message || code || '?' });
                    }
                    // Function unreachable: fall back to local generation below
                }
            }

            if (!deedData) {
                const { geometry, walked } = buildLocalGeometry(task);
                deedData = {
                    type: 'FeatureCollection',
                    metadata: {
                        generatedBy: 'Diaspora Trust Platform (FarmTrust)',
                        timestamp: new Date().toISOString(),
                        taskId: task.id,
                        ownerId: userId,
                        calculatedAreaHa: task.calculatedAreaHa || null,
                        legalDisclaimer: walked
                            ? 'Relevé GPS horodaté pour dossier cadastral.'
                            : 'Limite importée d’un levé, non vérifiée par un relevé GPS terrain.',
                    },
                    features: [
                        {
                            type: 'Feature',
                            properties: {
                                title: task.title,
                                status: walked ? 'VERIFIED_GPS_BOUNDARY' : 'IMPORTED_SURVEY_UNVERIFIED',
                                disclaimer: DEED_DISCLAIMER,
                            },
                            geometry,
                        },
                    ],
                };
            }

            const blob = new Blob([JSON.stringify(deedData, null, 2)], { type: 'application/geo+json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `Acte_Numerique_${task.id}.geojson`;
            a.click();
            URL.revokeObjectURL(url);
        } catch (err: any) {
            console.error(err);
            const text = err instanceof DeedError
                ? ta(err.key, err.params)
                : ta('legal.deedServerError', { message: err?.message || '?' });
            setDeedError({ taskId: task.id, text });
        } finally {
            setGeneratingId(null);
        }
    };

    return (
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 flex flex-col h-full">
            {/* Header / Tabs */}
            <div className="p-4 border-b border-gray-100 flex gap-4" role="tablist">
                <button
                    role="tab"
                    aria-selected={activeTab === 'vault'}
                    onClick={() => setActiveTab('vault')}
                    className={`pb-2 text-sm font-semibold transition-colors ${activeTab === 'vault' ? 'text-primary border-b-2 border-primary' : 'text-gray-400 hover:text-gray-600'}`}
                >
                    {ta('legal.vaultTab')}
                </button>
                <button
                    role="tab"
                    aria-selected={activeTab === 'import'}
                    onClick={() => setActiveTab('import')}
                    className={`pb-2 text-sm font-semibold transition-colors ${activeTab === 'import' ? 'text-primary border-b-2 border-primary' : 'text-gray-400 hover:text-gray-600'}`}
                >
                    {ta('legal.importTab')}
                </button>
                <button
                    role="tab"
                    aria-selected={activeTab === 'deeds'}
                    onClick={() => setActiveTab('deeds')}
                    className={`pb-2 text-sm font-semibold transition-colors ${activeTab === 'deeds' ? 'text-primary border-b-2 border-primary' : 'text-gray-400 hover:text-gray-600'}`}
                >
                    {ta('legal.deedsTab')}
                </button>
            </div>

            {/* Content */}
            <div className="p-6 flex-1 overflow-y-auto">
                {activeTab === 'vault' && (
                    <div className="space-y-6">
                        <div className="bg-info-soft/50 p-4 rounded-lg">
                            <div className="flex items-center gap-2 mb-1 flex-wrap">
                                <h3 className="text-info font-medium">{ta('legal.safeKeeping')}</h3>
                                <span className="text-xs font-bold uppercase px-2 py-0.5 rounded-full bg-white text-info border border-info-soft">
                                    {ta('legal.comingSoon')}
                                </span>
                            </div>
                            <p className="text-info text-sm">{ta('legal.vaultComingSoonDesc')}</p>
                        </div>

                        {/* Drop zone placeholder: there is no storage backend yet, so it is not interactive */}
                        <div aria-disabled="true" className="border-2 border-dashed border-gray-300 rounded-xl p-8 text-center bg-gray-50 opacity-60">
                            <div className="text-4xl mb-3">📄</div>
                            <p className="text-sm font-medium text-gray-700">{ta('legal.dropPdf')}</p>
                            <p className="text-xs text-gray-500 mt-1 font-semibold uppercase">{ta('legal.comingSoon')}</p>
                        </div>

                        {/* Sample rows only: nothing is stored yet */}
                        <div>
                            <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-3">{ta('legal.exampleDocs')}</h4>
                            <div className="space-y-2">
                                <DocumentRow
                                    name="Titre_Foncier_Ecrit.pdf"
                                    date={new Date(2024, 9, 12).toLocaleDateString(dateLocale, { day: 'numeric', month: 'short', year: 'numeric' })}
                                    size="2.4 MB"
                                    exampleLabel={ta('legal.exampleBadge')}
                                />
                                <DocumentRow
                                    name="Plan_Cadastral_v2.pdf"
                                    date={new Date(2025, 0, 15).toLocaleDateString(dateLocale, { day: 'numeric', month: 'short', year: 'numeric' })}
                                    size="1.1 MB"
                                    exampleLabel={ta('legal.exampleBadge')}
                                />
                            </div>
                        </div>
                    </div>
                )}

                {activeTab === 'import' && (
                    <div className="space-y-4">
                        <div className="bg-primary-faint p-4 rounded-lg">
                            <h3 className="text-primary-dark font-medium mb-1">{ta('legal.boundary')}</h3>
                            <p className="text-primary text-sm">{ta('legal.boundaryDesc')}</p>
                        </div>

                        <div className="border border-gray-200 rounded-lg p-2">
                            <SurveyImporter userId={userId} />
                        </div>
                    </div>
                )}

                {activeTab === 'deeds' && (
                    <div className="space-y-4">
                        <div className="bg-primary-faint p-4 rounded-lg">
                            <h3 className="text-primary-dark font-medium mb-1">{ta('legal.deedsTitle')}</h3>
                            <p className="text-primary text-sm">{ta('legal.deedsDesc')}</p>
                        </div>

                        {measuredTasks.length === 0 ? (
                            <p className="text-sm text-gray-400 italic py-8 text-center">{ta('legal.noMeasuredTasks')}</p>
                        ) : (
                            <div className="space-y-3">
                                {measuredTasks.map(task => (
                                    <div key={task.id} className="p-4 border border-gray-200 rounded-xl hover:bg-gray-50">
                                      <div className="flex items-center justify-between gap-4">
                                        <div>
                                            <p className="font-semibold text-gray-900 text-sm">{task.title}</p>
                                            <p className="text-xs text-gray-500">
                                                ID: {task.id} {task.calculatedAreaHa ? `• ${task.calculatedAreaHa} ha` : ''}
                                            </p>
                                        </div>
                                        <button
                                            onClick={() => handleDownloadDeed(task)}
                                            disabled={generatingId === task.id}
                                            className="px-4 py-2 bg-primary hover:bg-primary-dark text-white text-xs font-bold rounded-lg transition-colors disabled:opacity-50"
                                        >
                                            {generatingId === task.id ? ta('appr.processing') : ta('legal.downloadGeoJson')}
                                        </button>
                                      </div>
                                      {deedError && deedError.taskId === task.id && (
                                          <p role="alert" className="mt-3 p-3 rounded text-xs font-medium bg-danger-soft text-danger">
                                              {deedError.text}
                                          </p>
                                      )}
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}

function DocumentRow({ name, date, size, exampleLabel }: { name: string, date: string, size: string, exampleLabel: string }) {
    return (
        <div className="flex items-center justify-between p-3 bg-gray-50 rounded-lg opacity-70">
            <div className="flex items-center gap-3">
                <div className="bg-danger-soft text-danger p-2 rounded text-xs">PDF</div>
                <div>
                    <p className="text-sm font-medium text-gray-900">
                        {name}
                        <span className="ml-2 text-[11px] font-bold uppercase px-2 py-0.5 rounded-full bg-white text-gray-500 border border-gray-300">{exampleLabel}</span>
                    </p>
                    <p className="text-xs text-gray-500">{date}</p>
                </div>
            </div>
            <span className="text-xs text-gray-400">{size}</span>
        </div>
    );
}
