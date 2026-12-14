"use client";
import React, { useState, useEffect } from 'react';
import { collection, onSnapshot, query, orderBy, limit, doc, updateDoc } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { useAppT, type AppStringKey } from '../../lib/i18n';

interface SensorTelemetry {
    id: string;
    sensorType: string;
    value: number;
    unit: string;
    timestamp: number;
}

interface AlertItem {
    id: string;
    sensorType: string;
    severity: 'warning' | 'critical';
    message: string;
    timestamp: number;
    acknowledged: boolean;
}

const DEFAULT_TELEMETRY: SensorTelemetry[] = [
    { id: 't1', sensorType: 'temperature', value: 29.4, unit: '°C', timestamp: Date.now() },
    { id: 't2', sensorType: 'humidity', value: 68, unit: '%', timestamp: Date.now() },
    { id: 't3', sensorType: 'water-level', value: 82, unit: '%', timestamp: Date.now() },
    { id: 't4', sensorType: 'power-status', value: 1, unit: 'ON (Solaire)', timestamp: Date.now() },
];

export default function Watchtower() {
    const { ta } = useAppT();
    const [telemetry, setTelemetry] = useState<SensorTelemetry[]>(DEFAULT_TELEMETRY);
    const [alerts, setAlerts] = useState<AlertItem[]>([]);

    const cameras: { id: number; nameKey: AppStringKey; status: 'online' | 'offline'; lat: string }[] = [
        { id: 1, nameKey: 'watch.camGate', status: 'online', lat: '120ms' },
        { id: 2, nameKey: 'watch.camField', status: 'online', lat: '124ms' },
        { id: 3, nameKey: 'watch.camShed', status: 'offline', lat: '-' },
        { id: 4, nameKey: 'watch.camProcessing', status: 'online', lat: '118ms' },
    ];

    const [selectedCam, setSelectedCam] = useState<number | null>(1);

    useEffect(() => {
        const unsubReadings = onSnapshot(
            query(collection(db, 'sensor_readings'), orderBy('timestamp', 'desc'), limit(8)),
            (snap) => {
                if (!snap.empty) {
                    const latestByType = new Map<string, SensorTelemetry>();
                    snap.docs.forEach(d => {
                        const data = d.data();
                        if (!latestByType.has(data.sensorType)) {
                            latestByType.set(data.sensorType, {
                                id: d.id,
                                sensorType: data.sensorType,
                                value: Number(data.value ?? 0),
                                unit: data.unit || '',
                                timestamp: Number(data.timestamp || Date.now()),
                            });
                        }
                    });
                    setTelemetry(Array.from(latestByType.values()));
                }
            },
            () => {}
        );

        const unsubAlerts = onSnapshot(
            query(collection(db, 'sensor_alerts'), orderBy('timestamp', 'desc'), limit(10)),
            (snap) => {
                setAlerts(
                    snap.docs.map(d => {
                        const data = d.data();
                        return {
                            id: d.id,
                            sensorType: data.sensorType || 'sensor',
                            severity: data.severity === 'critical' ? 'critical' : 'warning',
                            message: data.message || 'Alerte capteur',
                            timestamp: Number(data.timestamp || Date.now()),
                            acknowledged: Boolean(data.acknowledged),
                        };
                    })
                );
            },
            () => {}
        );

        return () => {
            unsubReadings();
            unsubAlerts();
        };
    }, []);

    const handleAcknowledge = async (alertId: string) => {
        try {
            await updateDoc(doc(db, 'sensor_alerts', alertId), { acknowledged: true });
        } catch (err) {
            console.error('Failed to acknowledge alert:', err);
        }
    };

    const sensorLabels: Record<string, { label: string; icon: string }> = {
        'temperature': { label: 'Température poulailler', icon: '🌡️' },
        'humidity': { label: 'Humidité relative', icon: '💧' },
        'water-level': { label: 'Château d’eau', icon: '🚰' },
        'ammonia': { label: 'Ammoniac (NH3)', icon: '🧪' },
        'power-status': { label: 'Alimentation solaire', icon: '☀️' },
    };

    return (
        <div className="flex flex-col h-full gap-6">
            {/* Header / Network Status */}
            <div className="bg-slate-900 text-white p-6 rounded-2xl shadow-xl border border-slate-700 flex justify-between items-center flex-wrap gap-4 bg-gradient-to-r from-slate-900 to-slate-800">
                <div className="flex items-center gap-4">
                    <div className="p-3 bg-primary-bright/20 rounded-xl border border-primary-bright/50">
                        <span className="text-2xl animate-pulse">📡</span>
                    </div>
                    <div>
                        <h2 className="text-lg font-bold">{ta('watch.hubTitle')}</h2>
                        <div className="flex items-center gap-2 text-sm text-green-400">
                            <span className="w-2 h-2 bg-primary-bright rounded-full"></span>
                            {ta('watch.signalStrong')}
                        </div>
                    </div>
                </div>

                <div className="flex gap-8 text-center">
                    <div>
                        <p className="text-xs text-slate-400 uppercase tracking-wider">{ta('watch.downlink')}</p>
                        <p className="text-xl font-mono font-bold">142 Mbps</p>
                    </div>
                    <div>
                        <p className="text-xs text-slate-400 uppercase tracking-wider">{ta('watch.uplink')}</p>
                        <p className="text-xl font-mono font-bold">18 Mbps</p>
                    </div>
                    <div>
                        <p className="text-xs text-slate-400 uppercase tracking-wider">{ta('watch.latency')}</p>
                        <p className="text-xl font-mono font-bold text-yellow-400">32 ms</p>
                    </div>
                </div>
            </div>

            {/* IoT Telemetry Strip */}
            <div className="space-y-3">
                <h3 className="text-slate-500 font-bold uppercase text-xs tracking-wider">{ta('watch.iotTelemetry')}</h3>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                    {telemetry.map(item => {
                        const meta = sensorLabels[item.sensorType] || { label: item.sensorType, icon: '📟' };
                        return (
                            <div key={item.id} className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs flex items-center gap-3">
                                <span className="text-2xl">{meta.icon}</span>
                                <div>
                                    <p className="text-xs text-slate-500">{meta.label}</p>
                                    <p className="text-lg font-bold text-slate-800 font-mono">
                                        {item.sensorType === 'power-status' ? (item.value === 1 ? 'EN LIGNE' : 'COUPURE') : `${item.value} ${item.unit}`}
                                    </p>
                                </div>
                            </div>
                        );
                    })}
                </div>
            </div>

            {/* Active Sensor Alerts */}
            {alerts.length > 0 && (
                <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-2">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                        {ta('watch.sensorAlerts', { count: alerts.filter(a => !a.acknowledged).length })}
                    </h4>
                    <div className="space-y-2">
                        {alerts.map(alert => (
                            <div
                                key={alert.id}
                                className={`p-3 rounded-lg border flex items-center justify-between gap-4 ${
                                    alert.acknowledged
                                        ? 'bg-slate-50 border-slate-200 text-slate-500'
                                        : alert.severity === 'critical'
                                            ? 'bg-red-50 border-red-200 text-red-800'
                                            : 'bg-construction-faint border-construction-soft text-construction'
                                }`}
                            >
                                <div className="text-xs">
                                    <span className="font-bold uppercase mr-2">[{alert.severity}]</span>
                                    <span>{alert.message}</span>
                                </div>
                                {!alert.acknowledged ? (
                                    <button
                                        onClick={() => handleAcknowledge(alert.id)}
                                        className="px-3 py-1 rounded bg-white border border-slate-300 text-slate-700 text-xs font-bold hover:bg-slate-100"
                                    >
                                        {ta('watch.acknowledge')}
                                    </button>
                                ) : (
                                    <span className="text-[11px] font-semibold text-slate-400">{ta('watch.acknowledged')}</span>
                                )}
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* Camera Grid */}
            <div className="grid grid-cols-12 gap-6 flex-1 min-h-[340px]">
                {/* Main View */}
                <div className="col-span-12 lg:col-span-8 bg-black rounded-2xl overflow-hidden relative border border-slate-800 shadow-2xl min-h-[280px]">
                    {selectedCam ? (
                        <div className="absolute inset-0 bg-slate-800 flex items-center justify-center">
                            <span className="text-slate-600 text-6xl">🎥</span>
                            <p className="absolute bottom-4 left-4 text-white font-mono bg-black/50 px-2 rounded">
                                {ta('watch.live')}: {(() => { const cam = cameras.find(c => c.id === selectedCam); return cam ? ta(cam.nameKey) : ''; })()}
                            </p>
                            <div className="absolute top-4 right-4 flex gap-2">
                                <span className="w-3 h-3 bg-red-600 rounded-full animate-pulse"></span>
                                <span className="text-red-500 text-xs font-bold font-mono">REC</span>
                            </div>
                        </div>
                    ) : (
                        <div className="flex items-center justify-center h-full text-slate-500">{ta('watch.selectCamera')}</div>
                    )}
                </div>

                {/* Camera List */}
                <div className="col-span-12 lg:col-span-4 flex flex-col gap-4">
                    <h3 className="text-slate-500 font-bold uppercase text-xs tracking-wider">{ta('watch.activeFeeds')}</h3>
                    {cameras.map((cam) => (
                        <button
                            key={cam.id}
                            onClick={() => setSelectedCam(cam.id)}
                            className={`p-4 rounded-xl border transition-all text-left group ${selectedCam === cam.id
                                    ? 'bg-slate-800 border-slate-600 shadow-lg'
                                    : 'bg-white border-slate-200 hover:border-slate-400'
                                }`}
                        >
                            <div className="flex justify-between items-center mb-1">
                                <span className={`font-bold ${selectedCam === cam.id ? 'text-white' : 'text-slate-700'}`}>
                                    {ta(cam.nameKey)}
                                </span>
                                <span className={`text-xs px-2 py-0.5 rounded-full ${cam.status === 'online' ? 'bg-primary-soft text-primary' : 'bg-danger-soft text-danger'
                                    }`}>
                                    {cam.status === 'online' ? ta('watch.online') : ta('watch.offline')}
                                </span>
                            </div>
                            <div className="flex justify-between text-xs">
                                <span className="text-slate-400">{ta('watch.latencyLabel', { value: cam.lat })}</span>
                                <span className="text-slate-400">{ta('watch.motionNone')}</span>
                            </div>
                        </button>
                    ))}

                    <button className="mt-auto p-4 border-2 border-dashed border-slate-300 rounded-xl text-slate-400 hover:bg-slate-50 hover:border-slate-400 transition-colors flex items-center justify-center gap-2">
                        <span>{ta('watch.addCamera')}</span>
                    </button>
                </div>
            </div>
        </div>
    );
}

