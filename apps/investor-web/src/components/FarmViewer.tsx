// web/components/FarmViewer.tsx
"use client";
import { useEffect, useState, useMemo } from 'react';
import Map, { Source, Layer } from 'react-map-gl/mapbox';
import type { FillLayerSpecification, LineLayerSpecification } from 'mapbox-gl';
import { db } from '../lib/firebase';
import { collection, onSnapshot, query } from 'firebase/firestore';
import 'mapbox-gl/dist/mapbox-gl.css';
import { useAppT } from '../lib/i18n';

// Mapbox token from environment variable
const MAPBOX_TOKEN = process.env.NEXT_PUBLIC_MAPBOX_TOKEN || '';

/** Ensure a GeoJSON ring is closed (first coord == last coord). */
function ensureRingClosure(coords: number[][]) {
    if (coords.length < 2) return;
    const first = coords[0];
    const last = coords[coords.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) {
        coords.push([...first]);
    }
}

/** Extract [lng, lat][] from either realityBoundary ({latitude,longitude}[]) or geojson string/object. */
function extractRealityRing(task: any): number[][] | null {
    if (Array.isArray(task.realityBoundary) && task.realityBoundary.length > 2) {
        const ring = task.realityBoundary.map((p: any) => [Number(p.longitude), Number(p.latitude)]);
        ensureRingClosure(ring);
        return ring;
    }
    if (task.geojson) {
        try {
            const parsed = typeof task.geojson === 'string' ? JSON.parse(task.geojson) : task.geojson;
            const ring = parsed?.geometry?.coordinates?.[0] || parsed?.coordinates?.[0];
            if (Array.isArray(ring) && ring.length > 2) {
                const copy = ring.map((c: number[]) => [Number(c[0]), Number(c[1])]);
                ensureRingClosure(copy);
                return copy;
            }
        } catch {
            // Ignore malformed GeoJSON
        }
    }
    return null;
}

export default function FarmViewer({ userId }: { userId: string }) {
    const { ta } = useAppT();
    const [tasks, setTasks] = useState<any[]>([]);
    const [viewState, setViewState] = useState({
        latitude: -5.041, // Kikwit / Kinshasa default
        longitude: 18.816,
        zoom: 15
    });

    useEffect(() => {
        const q = query(collection(db, 'tasks'));
        const unsubscribe = onSnapshot(q, (snapshot) => {
            const data = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
            setTasks(data);

            // Auto-center on the first task that has boundary coordinates
            for (const t of data as any[]) {
                if (Array.isArray(t.targetBoundary) && t.targetBoundary.length > 0) {
                    setViewState(prev => ({
                        ...prev,
                        latitude: Number(t.targetBoundary[0].latitude),
                        longitude: Number(t.targetBoundary[0].longitude),
                    }));
                    break;
                }
                const ring = extractRealityRing(t);
                if (ring && ring.length > 0) {
                    setViewState(prev => ({
                        ...prev,
                        latitude: ring[0][1],
                        longitude: ring[0][0],
                    }));
                    break;
                }
            }
        });
        return () => unsubscribe();
    }, [userId]);

    // Quick Data Mapping for Visualization
    const geoJsonData = useMemo(() => {
        const features: any[] = [];

        tasks.forEach(task => {
            // LAYER 1: LEGAL (Blue) - "Surveyor's Import"
            if (task.targetBoundary?.length > 2) {
                const coords = task.targetBoundary.map((p: any) => [Number(p.longitude), Number(p.latitude)]);
                ensureRingClosure(coords);

                features.push({
                    type: 'Feature',
                    properties: { type: 'legal', id: task.id, title: task.title },
                    geometry: { type: 'Polygon', coordinates: [coords] }
                });
            }

            // LAYER 2: REALITY (Red) - "Michel's GPS Walk"
            const rCoords = extractRealityRing(task);
            if (rCoords) {
                features.push({
                    type: 'Feature',
                    properties: { type: 'reality', id: task.id, title: task.title },
                    geometry: { type: 'Polygon', coordinates: [rCoords] }
                });
            }
        });

        return {
            type: 'FeatureCollection',
            features
        };
    }, [tasks]);

    // Truth Gap Alert Logic
    const activeAlert = useMemo(() => {
        return tasks.some(t => t.targetBoundary?.length > 2 && extractRealityRing(t) !== null);
    }, [tasks]);

    const legalStyle: Omit<FillLayerSpecification, 'source'> = {
        id: 'legal-fill',
        type: 'fill',
        paint: {
            'fill-color': '#0000FF',
            'fill-opacity': 0.2
        },
        filter: ['==', 'type', 'legal']
    };

    const legalOutline: Omit<LineLayerSpecification, 'source'> = {
        id: 'legal-outline',
        type: 'line',
        paint: {
            'line-color': '#0000FF',
            'line-width': 2
        },
        filter: ['==', 'type', 'legal']
    };

    const realityStyle: Omit<FillLayerSpecification, 'source'> = {
        id: 'reality-fill',
        type: 'fill',
        paint: {
            'fill-color': '#FF0000',
            'fill-opacity': 0.2
        },
        filter: ['==', 'type', 'reality']
    };

    const realityOutline: Omit<LineLayerSpecification, 'source'> = {
        id: 'reality-outline',
        type: 'line',
        paint: {
            'line-color': '#FF0000',
            'line-width': 3,
            'line-dasharray': [2, 1]
        },
        filter: ['==', 'type', 'reality']
    };

    return (
        <div className="h-full w-full rounded-xl overflow-hidden shadow-lg border border-gray-200 relative bg-slate-900">
            {MAPBOX_TOKEN ? (
                <Map
                    {...viewState}
                    onMove={evt => setViewState(evt.viewState)}
                    mapStyle="mapbox://styles/mapbox/satellite-v9"
                    mapboxAccessToken={MAPBOX_TOKEN}
                >
                    <Source id="farm-data" type="geojson" data={geoJsonData as any}>
                        <Layer {...legalStyle} />
                        <Layer {...legalOutline} />
                        <Layer {...realityStyle} />
                        <Layer {...realityOutline} />
                    </Source>
                </Map>
            ) : (
                /* Interactive CAD / Satellite Radar Fallback when Mapbox token is not configured */
                <div className="h-full w-full flex flex-col items-center justify-center relative bg-gradient-to-br from-slate-950 via-emerald-950 to-slate-900 text-white p-6">
                    <svg className="w-full h-full max-w-lg max-h-96 opacity-90" viewBox="0 0 400 300">
                        <defs>
                            <pattern id="grid" width="25" height="25" patternUnits="userSpaceOnUse">
                                <path d="M 25 0 L 0 0 0 25" fill="none" stroke="rgba(255,255,255,0.07)" strokeWidth="1" />
                            </pattern>
                        </defs>
                        <rect width="400" height="300" fill="url(#grid)" />
                        {/* Legal Polygon (Blue) */}
                        <polygon
                            points="80,60 310,60 320,230 90,235"
                            fill="rgba(59, 130, 246, 0.22)"
                            stroke="#3B82F6"
                            strokeWidth="2.5"
                        />
                        {/* Reality GPS Walk Polygon (Red Dashed) */}
                        <polygon
                            points="85,68 295,72 305,220 95,225"
                            fill="rgba(239, 68, 68, 0.22)"
                            stroke="#EF4444"
                            strokeWidth="2.5"
                            strokeDasharray="6 4"
                        />
                        <circle cx="85" cy="68" r="4" fill="#10B981" />
                        <text x="95" y="88" fill="#E2E8F0" fontSize="11" fontFamily="monospace">
                            Ferme de Kikwit ({viewState.latitude.toFixed(3)}, {viewState.longitude.toFixed(3)})
                        </text>
                        <text x="95" y="106" fill="#94A3B8" fontSize="10" fontFamily="monospace">
                            {geoJsonData.features.length} polygone(s) GPS synchronisé(s)
                        </text>
                    </svg>
                </div>
            )}

            {activeAlert && (
                <div className="absolute top-4 left-1/2 transform -translate-x-1/2 bg-red-600 text-white px-6 py-3 rounded-full shadow-xl flex items-center gap-3 animate-pulse z-50">
                    <span className="text-2xl">&#9888;&#65039;</span>
                    <div>
                        <p className="font-bold text-sm">{ta('map.truthGap')}</p>
                        <p className="text-xs opacity-90">{ta('map.truthGapDesc')}</p>
                    </div>
                </div>
            )}

            <div className="absolute bottom-4 left-4 bg-white/90 backdrop-blur p-4 rounded-xl text-xs z-10 shadow-sm border border-gray-200">
                <div className="flex items-center gap-2 mb-2">
                    <div className="w-3 h-3 bg-blue-500/20 border border-blue-500 rounded"></div>
                    <span className="font-medium text-gray-700">{ta('map.legalBoundary')}</span>
                </div>
                <div className="flex items-center gap-2">
                    <div className="w-3 h-3 bg-red-500/20 border border-red-500 border-dashed rounded"></div>
                    <span className="font-medium text-gray-700">{ta('map.reality')}</span>
                </div>
            </div>
        </div>
    );
}

