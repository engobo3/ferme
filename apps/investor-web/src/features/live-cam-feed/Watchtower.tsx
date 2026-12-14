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
    severity: 'info' | 'warning' | 'critical';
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

/** How many alerts to fetch (sorted client-side) and how many to display. */
const ALERTS_FETCH_LIMIT = 30;
const ALERTS_DISPLAY_LIMIT = 10;

/**
 * Normalise a stored timestamp to milliseconds. Legacy docs hold a number,
 * newer ones a Firestore Timestamp (toMillis()); a missing value sorts last.
 */
function toMillis(value: any): number {
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    if (value && typeof value.toMillis === 'function') {
        const ms = value.toMillis();
        return Number.isFinite(ms) ? ms : 0;
    }
    if (value && typeof value.seconds === 'number') return value.seconds * 1000;
    return 0;
}

/** Legacy docs use the field `type` and the value `water_level`. */
function normaliseSensorType(data: any): string {
    const raw = String(data.sensorType ?? data.type ?? '').trim();
    if (raw === 'water_level') return 'water-level';
    return raw || 'unknown';
}

const SENSOR_META: Record<string, { labelKey: AppStringKey; icon: string }> = {
    'temperature': { labelKey: 'watch.sensorTemperature', icon: '🌡️' },
    'humidity': { labelKey: 'watch.sensorHumidity', icon: '💧' },
    'water-level': { labelKey: 'watch.sensorWaterLevel', icon: '🚰' },
    'ammonia': { labelKey: 'watch.sensorAmmonia', icon: '🧪' },
    'power-status': { labelKey: 'watch.sensorPower', icon: '☀️' },
    'unknown': { labelKey: 'watch.sensorUnknown', icon: '📟' },
};

const SEVERITY_KEYS: Record<AlertItem['severity'], AppStringKey> = {
    info: 'watch.severityInfo',
    warning: 'watch.severityWarning',
    critical: 'watch.severityCritical',
};

function DemoBadge({ label }: { label: string }) {
    return (
        <span className="inline-block text-[11px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-construction-faint text-construction border border-construction-soft">
            {label}
        </span>
    );
}

export default function Watchtower() {
    const { ta } = useAppT();
    // null = no real reading has arrived (empty collection or listener error): demo values are shown.
    const [liveTelemetry, setLiveTelemetry] = useState<SensorTelemetry[] | null>(null);
    const [alerts, setAlerts] = useState<AlertItem[]>([]);
    const [readingsError, setReadingsError] = useState<string | null>(null);
    const [alertsError, setAlertsError] = useState<string | null>(null);

    const telemetry = liveTelemetry ?? DEFAULT_TELEMETRY;
    const isDemoTelemetry = liveTelemetry === null;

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
                setReadingsError(null);
                const readings: SensorTelemetry[] = snap.docs.map(d => {
                    const data = d.data();
                    return {
                        id: d.id,
                        sensorType: normaliseSensorType(data),
                        value: Number(data.value ?? 0),
                        unit: data.unit || '',
                        timestamp: toMillis(data.timestamp),
                    };
                });
                // Newest first by normalised time, then keep the latest reading per sensor.
                readings.sort((x, y) => y.timestamp - x.timestamp);
                const latestByType = new Map<string, SensorTelemetry>();
                readings.forEach(r => {
                    if (!latestByType.has(r.sensorType)) latestByType.set(r.sensorType, r);
                });
                setLiveTelemetry(latestByType.size > 0 ? Array.from(latestByType.values()) : null);
            },
            (error) => {
                console.error(error);
                setReadingsError(error.message);
            }
        );

        const unsubAlerts = onSnapshot(
            query(collection(db, 'sensor_alerts'), orderBy('timestamp', 'desc'), limit(ALERTS_FETCH_LIMIT)),
            (snap) => {
                setAlertsError(null);
                const list: AlertItem[] = snap.docs.map(d => {
                    const data = d.data();
                    const severity: AlertItem['severity'] =
                        data.severity === 'critical' || data.severity === 'info' ? data.severity : 'warning';
                    return {
                        id: d.id,
                        sensorType: normaliseSensorType(data),
                        severity,
                        // Empty message: the translated default is applied at render time.
                        message: typeof data.message === 'string' ? data.message : '',
                        timestamp: toMillis(data.timestamp),
                        acknowledged: Boolean(data.acknowledged),
                    };
                });
                list.sort((x, y) => y.timestamp - x.timestamp);
                setAlerts(list.slice(0, ALERTS_DISPLAY_LIMIT));
            },
            (error) => {
                console.error(error);
                setAlertsError(error.message);
            }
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

    const listenerError = readingsError || alertsError;

    return (
        <div className="flex flex-col h-full gap-6">
            {/* Header / Network Status */}
            <div className="bg-slate-900 text-white p-6 rounded-2xl shadow-xl border border-slate-700 flex justify-between items-center flex-wrap gap-4 bg-gradient-to-r from-slate-900 to-slate-800">
                <div className="flex items-center gap-4">
                    <div className="p-3 bg-primary-bright/20 rounded-xl border border-primary-bright/50">
                        <span className="text-2xl animate-pulse">📡</span>
                    </div>
                    <div>
                        <h2 className="text-lg font-bold flex items-center gap-2 flex-wrap">
                            {ta('watch.hubTitle')}
                            <DemoBadge label={ta('watch.demoPreview')} />
                        </h2>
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
                <h3 className="text-slate-500 font-bold uppercase text-xs tracking-wider flex items-center gap-2 flex-wrap">
                    {ta('watch.iotTelemetry')}
                    {isDemoTelemetry && <DemoBadge label={ta('watch.demoData')} />}
                </h3>
                {listenerError && (
                    <p role="alert" className="p-3 rounded text-xs font-medium bg-danger-soft text-danger">
                        {ta('watch.listenerError', { message: listenerError })}
                    </p>
                )}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                    {telemetry.map(item => {
                        const known = SENSOR_META[item.sensorType];
                        const meta = known
                            ? { label: ta(known.labelKey), icon: known.icon }
                            : { label: item.sensorType, icon: '📟' };
                        return (
                            <div key={item.id} className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs flex items-center gap-3">
                                <span className="text-2xl">{meta.icon}</span>
                                <div>
                                    <p className="text-xs text-slate-500">{meta.label}</p>
                                    <p className="text-lg font-bold text-slate-800 font-mono">
                                        {item.sensorType === 'power-status' ? (item.value === 1 ? ta('watch.powerOn') : ta('watch.powerOff')) : `${item.value} ${item.unit}`}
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
                                            : alert.severity === 'info'
                                                ? 'bg-info-soft/50 border-info-soft text-info'
                                            : 'bg-construction-faint border-construction-soft text-construction'
                                }`}
                            >
                                <div className="text-xs">
                                    <span className="font-bold uppercase mr-2">[{ta(SEVERITY_KEYS[alert.severity])}]</span>
                                    <span>{alert.message || ta('watch.sensorAlertDefault')}</span>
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
                                {ta('watch.previewLabel')}: {(() => { const cam = cameras.find(c => c.id === selectedCam); return cam ? ta(cam.nameKey) : ''; })()}
                            </p>
                            <div className="absolute top-4 right-4 flex items-center gap-2">
                                <DemoBadge label={ta('watch.demoPreview')} />
                                <span className="text-slate-400 text-xs font-bold font-mono">{ta('watch.noStream')}</span>
                            </div>
                        </div>
                    ) : (
                        <div className="flex items-center justify-center h-full text-slate-500">{ta('watch.selectCamera')}</div>
                    )}
                </div>

                {/* Camera List */}
                <div className="col-span-12 lg:col-span-4 flex flex-col gap-4">
                    <h3 className="text-slate-500 font-bold uppercase text-xs tracking-wider flex items-center gap-2 flex-wrap">
                        {ta('watch.activeFeeds')}
                        <DemoBadge label={ta('watch.demoPreview')} />
                    </h3>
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

