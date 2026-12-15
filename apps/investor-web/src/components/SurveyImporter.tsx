// web/components/SurveyImporter.tsx
"use client";
import React, { useState } from 'react';
import { kml, gpx } from '@mapbox/togeojson';
import { db } from '../lib/firebase';
import { collection, addDoc, serverTimestamp } from 'firebase/firestore';
import * as turf from '@turf/turf';
import { useAppT, type AppStringKey } from '../lib/i18n';
import { useFarms } from '../lib/useFarms';

interface StatusMessage {
    text: string;
    isError: boolean;
}

/** Largest survey file we accept (checked before the file is read). */
const MAX_FILE_BYTES = 5 * 1024 * 1024;

/** Error carrying an i18n key so the message is translated where it is shown. */
class SurveyError extends Error {
    constructor(public key: AppStringKey) {
        super(key);
    }
}

/** Outer ring of the first polygon in a geometry (Polygon / MultiPolygon / GeometryCollection). */
function findPolygonRing(geometry: any): any[] | null {
    if (!geometry) return null;
    if (geometry.type === 'Polygon') return geometry.coordinates?.[0] ?? null;
    if (geometry.type === 'MultiPolygon') return geometry.coordinates?.[0]?.[0] ?? null;
    if (geometry.type === 'GeometryCollection' && Array.isArray(geometry.geometries)) {
        for (const g of geometry.geometries) {
            const ring = findPolygonRing(g);
            if (ring) return ring;
        }
    }
    return null;
}

/** First walked line in a geometry (LineString / MultiLineString / GeometryCollection). */
function findLine(geometry: any): any[] | null {
    if (!geometry) return null;
    if (geometry.type === 'LineString') return geometry.coordinates ?? null;
    if (geometry.type === 'MultiLineString') return geometry.coordinates?.[0] ?? null;
    if (geometry.type === 'GeometryCollection' && Array.isArray(geometry.geometries)) {
        for (const g of geometry.geometries) {
            const line = findLine(g);
            if (line) return line;
        }
    }
    return null;
}

/**
 * Validate raw [lng, lat, (alt)] positions and return a closed [lng, lat] ring.
 * Throws a SurveyError when the data cannot be a plot boundary.
 */
function toValidatedRing(raw: any[]): number[][] {
    const ring: number[][] = [];
    for (const c of raw) {
        const lng = Array.isArray(c) ? c[0] : NaN;
        const lat = Array.isArray(c) ? c[1] : NaN;
        if (
            typeof lng !== 'number' || typeof lat !== 'number' ||
            !Number.isFinite(lng) || !Number.isFinite(lat) ||
            lng < -180 || lng > 180 || lat < -90 || lat > 90
        ) {
            throw new SurveyError('survey.invalidCoords');
        }
        ring.push([lng, lat]);
    }

    const distinct = new Set(ring.map(c => `${c[0]},${c[1]}`));
    if (distinct.size < 3) {
        throw new SurveyError('survey.tooFewPoints');
    }

    // Close the ring (a GPX track / KML path walked around the plot is open).
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) {
        ring.push([first[0], first[1]]);
    }
    return ring;
}

export default function SurveyImporter({ userId }: { userId: string }) {
    const { ta } = useAppT();
    const { farms } = useFarms();
    const [farmId, setFarmId] = useState('');
    const selectedFarm = farms.find(f => f.id === farmId) ?? farms[0];
    const [status, setStatus] = useState<StatusMessage | null>(null);
    const [loading, setLoading] = useState(false);
    const [previewData, setPreviewData] = useState<{ areaHa: number, coordinates: any[] } | null>(null);

    const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const input = e.target;
        const file = input.files?.[0];
        if (!file) return;
        // Browser-only: the native DOMParser does not exist during prerender.
        if (typeof window === 'undefined' || typeof window.DOMParser === 'undefined') return;

        setLoading(true);
        setStatus({ text: ta('survey.parsing', { name: file.name }), isError: false });
        setPreviewData(null);

        try {
            if (file.size > MAX_FILE_BYTES) {
                throw new SurveyError('survey.tooLarge');
            }

            const lowerName = file.name.toLowerCase();
            const isKml = lowerName.endsWith('.kml');
            const isGpx = lowerName.endsWith('.gpx');
            if (!isKml && !isGpx) {
                throw new SurveyError('survey.unsupported');
            }

            const text = await file.text();
            const parser = new window.DOMParser();
            const dom = parser.parseFromString(text, 'text/xml');

            // Gatekeeper: Reject bad XML immediately
            if (dom.getElementsByTagName("parsererror").length > 0) {
                throw new SurveyError('survey.invalidXml');
            }

            const geojson: any = isKml ? kml(dom) : gpx(dom);
            const geometries: any[] = (geojson?.features ?? []).map((f: any) => f?.geometry).filter(Boolean);

            // Prefer the first real polygon; otherwise a track / route / path
            // walked around the plot is the boundary.
            let rawRing: any[] | null = null;
            for (const g of geometries) {
                rawRing = findPolygonRing(g);
                if (rawRing) break;
            }
            if (!rawRing) {
                for (const g of geometries) {
                    rawRing = findLine(g);
                    if (rawRing) break;
                }
            }
            if (!Array.isArray(rawRing)) {
                throw new SurveyError('survey.noPolygon');
            }

            const ring = toValidatedRing(rawRing);

            // Calculate Area
            const areaSqMeters = turf.area(turf.polygon([ring]));
            if (!Number.isFinite(areaSqMeters) || areaSqMeters <= 0) {
                throw new SurveyError('survey.zeroArea');
            }
            const areaHa = Number((areaSqMeters / 10000).toFixed(2));

            setPreviewData({
                areaHa,
                coordinates: ring.map((coord: number[]) => ({
                    longitude: coord[0],
                    latitude: coord[1]
                }))
            });

            setStatus({ text: ta('survey.parsed', { area: areaHa }), isError: false });
        } catch (error: any) {
            console.error(error);
            const message = error instanceof SurveyError ? ta(error.key) : error.message;
            setStatus({ text: ta('survey.error', { message }), isError: true });
        } finally {
            setLoading(false);
            // Let the same file be chosen again (otherwise `change` does not fire).
            input.value = '';
        }
    };

    const confirmUpload = async () => {
        if (!previewData) return;
        if (!selectedFarm) {
            setStatus({ text: ta('survey.noFarm'), isError: true });
            return;
        }
        setLoading(true);
        setStatus({ text: ta('survey.uploading'), isError: false });

        try {
            // Save as a new "Master Task" or "Farm Record".
            // Persisted text is French — the platform's working language.
            await addDoc(collection(db, 'tasks'), {
                title: `Levé importé (${previewData.areaHa} ha)`,
                description: `Importé depuis un fichier de levé professionnel. Superficie : ${previewData.areaHa} hectares.`,
                farmId: selectedFarm.id,
                assignedTo: userId,
                status: 'pending',
                payoutAmount: 0,
                payoutCurrency: selectedFarm.region === 'cotonou' ? 'XOF' : 'CDF',
                isPaid: false,
                dueDate: Date.now() + 30 * 24 * 60 * 60 * 1000, // 30 days default
                // Government-Ready "Ghost Polygon"
                targetBoundary: previewData.coordinates,
                calculatedAreaHa: previewData.areaHa,
                sourceType: 'professional_import',
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
            });

            setStatus({ text: ta('survey.success'), isError: false });
            setPreviewData(null);
        } catch (error: any) {
            console.error(error);
            setStatus({ text: ta('survey.error', { message: error.message }), isError: true });
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="p-6 bg-white rounded-xl shadow-sm border border-gray-100">
            <h2 className="text-xl font-bold mb-4 text-gray-800">{ta('survey.title')}</h2>
            <div className="border-2 border-dashed border-gray-300 rounded-lg p-8 text-center hover:bg-gray-50 transition-colors">
                <input
                    type="file"
                    accept=".kml,.gpx"
                    onChange={handleFileUpload}
                    className="hidden"
                    id="survey-upload"
                    disabled={loading}
                />
                <label htmlFor="survey-upload" className="cursor-pointer block">
                    <div className="text-4xl mb-2">📥</div>
                    <span className="text-sm text-gray-500 font-medium">
                        {loading ? ta('survey.processing') : ta('survey.clickUpload')}
                    </span>
                    <p className="text-xs text-gray-400 mt-2">{ta('survey.compatible')}</p>
                </label>
            </div>
            {previewData && (
                <div className="mt-4">
                    <label className="block text-xs font-bold text-gray-500 uppercase mb-1">{ta('appr.taskFarmLabel')}</label>
                    <select
                        value={selectedFarm?.id ?? ''}
                        onChange={e => setFarmId(e.target.value)}
                        disabled={farms.length === 0}
                        className="w-full max-w-xs px-3 py-2 border border-gray-300 rounded-lg text-sm"
                    >
                        {farms.length === 0 && <option value="">{ta('appr.noFarmOption')}</option>}
                        {farms.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                    </select>
                </div>
            )}
            {previewData && (
                <div className="mt-6 bg-info-soft/50 p-4 rounded-lg border border-info-soft">
                    <h4 className="font-bold text-info mb-2">{ta('survey.analysis')}</h4>
                    <div className="flex justify-between items-center mb-4">
                        <span className="text-sm text-info">{ta('survey.calculatedArea')}</span>
                        <span className="text-xl font-bold text-info">{previewData.areaHa} ha</span>
                    </div>
                    <button
                        onClick={confirmUpload}
                        disabled={loading}
                        className="w-full bg-primary hover:bg-primary-dark text-white font-bold py-3 rounded-lg shadow-sm transition-all"
                    >
                        {loading ? ta('survey.saving') : ta('survey.confirmSave')}
                    </button>
                    <p className="text-center text-xs text-info/70 mt-2">{ta('survey.updateNote')}</p>
                </div>
            )}

            {status && !previewData && (
                <div className={`mt-4 p-3 rounded text-sm font-medium ${status.isError ? 'bg-danger-soft text-danger' : 'bg-primary-faint text-primary'}`}>
                    {status.text}
                </div>
            )}
        </div>
    );
}
