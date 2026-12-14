"use client";
import React, { useState, useEffect } from 'react';
import { collection, onSnapshot, query } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { useI18n } from '@diaspora-trust/shared-ui';
import SurveyImporter from './SurveyImporter';
import { db, functions } from '../lib/firebase';
import { useAppT } from '../lib/i18n';

export default function LegalTools({ userId }: { userId: string }) {
    const { locale } = useI18n();
    const { ta } = useAppT();
    const [activeTab, setActiveTab] = useState<'vault' | 'import' | 'deeds'>('vault');
    const [measuredTasks, setMeasuredTasks] = useState<any[]>([]);
    const [generatingId, setGeneratingId] = useState<string | null>(null);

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
        try {
            let deedData: any = null;
            if (task.geojson) {
                try {
                    const generateDeed = httpsCallable(functions, 'generateDigitalDeed');
                    const res = await generateDeed({ taskId: task.id });
                    const payload = res.data as { deedData?: any };
                    deedData = payload?.deedData;
                } catch {
                    // Fallback to local generation below
                }
            }

            if (!deedData) {
                const coords = (task.realityBoundary || task.targetBoundary || []).map((p: any) => [p.longitude, p.latitude]);
                deedData = {
                    type: 'FeatureCollection',
                    metadata: {
                        generatedBy: 'Diaspora Trust Platform (FarmTrust)',
                        timestamp: new Date().toISOString(),
                        taskId: task.id,
                        ownerId: userId,
                        calculatedAreaHa: task.calculatedAreaHa || null,
                        legalDisclaimer: 'Relevé GPS horodaté pour dossier cadastral.',
                    },
                    features: [
                        {
                            type: 'Feature',
                            properties: {
                                title: task.title,
                                status: 'VERIFIED_GPS_BOUNDARY',
                            },
                            geometry: task.geojson
                                ? (typeof task.geojson === 'string' ? JSON.parse(task.geojson).geometry || JSON.parse(task.geojson) : task.geojson)
                                : { type: 'Polygon', coordinates: [coords] },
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
                            <h3 className="text-info font-medium mb-1">{ta('legal.safeKeeping')}</h3>
                            <p className="text-info text-sm">{ta('legal.safeKeepingDesc')}</p>
                        </div>

                        {/* Drop Zone */}
                        <div className="border-2 border-dashed border-gray-300 rounded-xl p-8 text-center bg-gray-50 hover:bg-white transition-colors cursor-pointer">
                            <div className="text-4xl mb-3">📄</div>
                            <p className="text-sm font-medium text-gray-700">{ta('legal.dropPdf')}</p>
                            <p className="text-xs text-gray-400 mt-1">{ta('legal.clickBrowse')}</p>
                        </div>

                        {/* Saved Docs List */}
                        <div>
                            <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-3">{ta('legal.storedDocs')}</h4>
                            <div className="space-y-2">
                                <DocumentRow
                                    name="Titre_Foncier_Ecrit.pdf"
                                    date={new Date(2024, 9, 12).toLocaleDateString(dateLocale, { day: 'numeric', month: 'short', year: 'numeric' })}
                                    size="2.4 MB"
                                />
                                <DocumentRow
                                    name="Plan_Cadastral_v2.pdf"
                                    date={new Date(2025, 0, 15).toLocaleDateString(dateLocale, { day: 'numeric', month: 'short', year: 'numeric' })}
                                    size="1.1 MB"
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
                                    <div key={task.id} className="p-4 border border-gray-200 rounded-xl flex items-center justify-between gap-4 hover:bg-gray-50">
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
                                ))}
                            </div>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}

function DocumentRow({ name, date, size }: { name: string, date: string, size: string }) {
    return (
        <div className="flex items-center justify-between p-3 bg-gray-50 rounded-lg hover:bg-gray-100 transition-colors cursor-pointer group">
            <div className="flex items-center gap-3">
                <div className="bg-danger-soft text-danger p-2 rounded text-xs">PDF</div>
                <div>
                    <p className="text-sm font-medium text-gray-900 group-hover:text-primary transition-colors">{name}</p>
                    <p className="text-xs text-gray-500">{date}</p>
                </div>
            </div>
            <span className="text-xs text-gray-400">{size}</span>
        </div>
    );
}

