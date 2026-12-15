"use client";
import React, { useEffect, useMemo, useState } from 'react';
import { collection, query, where, onSnapshot, addDoc } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { formatMoney, type CurrencyCode, type TaskStatus } from '@diaspora-trust/core-logic';
import { getTaskStatusDisplay, useI18n } from '@diaspora-trust/shared-ui';
import { db, functions } from '../../lib/firebase';
import { useAppT, type AppStringKey } from '../../lib/i18n';
import { useFarms } from '../../lib/useFarms';

/** A confidence reason, kept as a key + params so it renders in both locales. */
interface AIReason {
    key: AppStringKey;
    params?: Record<string, string | number>;
}

/**
 * Simulates an ML pipeline that scores task evidence quality.
 * In production, this would call a Cloud Function running
 * the TFLite model on uploaded photos.
 */
function computeAIConfidence(task: any): { score: number; reasons: AIReason[] } {
    let score = 50; // Base score
    const reasons: AIReason[] = [];

    // Evidence quantity
    const evidenceCount = task.evidence?.length || 0;
    if (evidenceCount >= 3) { score += 15; reasons.push({ key: 'appr.reasonPhotosVerified', params: { count: evidenceCount } }); }
    else if (evidenceCount >= 1) { score += 8; reasons.push({ key: 'appr.reasonPhotosAttached', params: { count: evidenceCount } }); }
    else { reasons.push({ key: 'appr.reasonNoPhotos' }); }

    // GPS verification
    const hasGps = task.evidence?.some((e: any) => e.gpsLocation);
    if (hasGps) { score += 15; reasons.push({ key: 'appr.reasonGps' }); }

    // GeoJSON boundary data
    if (task.geojson || task.targetBoundary || task.realityBoundary) { score += 10; reasons.push({ key: 'appr.reasonBoundary' }); }

    // Task description completeness
    if (task.description && task.description.length > 50) { score += 5; reasons.push({ key: 'appr.reasonDetailed' }); }

    // Payout amount sanity (small amounts are lower risk)
    if (task.payoutAmount && task.payoutAmount < 100000) { score += 5; reasons.push({ key: 'appr.reasonLowRisk' }); }

    return { score: Math.min(score, 99), reasons };
}

function getConfidenceBadge(score: number): { labelKey: AppStringKey; color: string; icon: string } {
    if (score >= 90) return { labelKey: 'appr.confHigh', color: 'bg-primary-soft text-primary border-primary-soft', icon: '🛡️' };
    if (score >= 70) return { labelKey: 'appr.confMedium', color: 'bg-construction-soft text-construction border-construction-soft', icon: '⚡' };
    return { labelKey: 'appr.confLow', color: 'bg-danger-soft text-danger border-danger-soft', icon: '⚠️' };
}

/** Firestore stores currency as a loose string; clamp to a known code (CDF default). */
function asCurrency(value: unknown): CurrencyCode {
    return value === 'XOF' || value === 'USD' ? value : 'CDF';
}

export default function ApprovalQueue() {
    const { t, locale } = useI18n();
    const { ta } = useAppT();
    const { farms, isAdmin, loading: farmsLoading } = useFarms();
    const [allTasks, setTasks] = useState<any[]>([]);
    const [allVoucherRequests, setVoucherRequests] = useState<any[]>([]);
    // An investor reviews work on their own farms only (the backend enforces
    // the same rule); an admin sees every farm.
    const farmIds = useMemo(() => new Set(farms.map(f => f.id)), [farms]);
    const farmName = (id: unknown) => farms.find(f => f.id === id)?.name ?? (typeof id === 'string' && id ? id : '—');
    const tasks = useMemo(
        () => (isAdmin ? allTasks : allTasks.filter(t => farmIds.has(t.farmId))),
        [allTasks, farmIds, isAdmin],
    );
    const voucherRequests = useMemo(
        () => (isAdmin ? allVoucherRequests : allVoucherRequests.filter(r => farmIds.has(r.farmId))),
        [allVoucherRequests, farmIds, isAdmin],
    );
    // Ids with an action in flight. A Set (not a single slot) so one row
    // finishing can never re-enable another row that is still processing.
    const [processingIds, setProcessingIds] = useState<Set<string>>(() => new Set());
    const [tasksError, setTasksError] = useState<string | null>(null);
    const [vouchersError, setVouchersError] = useState<string | null>(null);
    const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
    const [feedback, setFeedback] = useState<{ text: string; isError: boolean } | null>(null);

    // New task creation state
    const [showNewTask, setShowNewTask] = useState(false);
    const [taskTitle, setTaskTitle] = useState('');
    const [taskDesc, setTaskDesc] = useState('');
    const [taskAmount, setTaskAmount] = useState('45000');
    const [taskCurrency, setTaskCurrency] = useState<'CDF' | 'XOF'>('CDF');
    const [creatingTask, setCreatingTask] = useState(false);
    const [taskFarmId, setTaskFarmId] = useState('');
    const selectedFarm = farms.find(f => f.id === taskFarmId) ?? farms[0];

    useEffect(() => {
        const qTasks = query(collection(db, 'tasks'), where('status', '==', 'in_review'));
        const unsubTasks = onSnapshot(qTasks, (snapshot) => {
            setTasks(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
            setTasksError(null);
        }, (error) => {
            console.error("Tasks listener failed:", error);
            setTasksError(error.message || error.code || 'Firestore');
        });

        const qVouchers = query(collection(db, 'voucher_requests'), where('status', '==', 'pending_approval'));
        const unsubVouchers = onSnapshot(qVouchers, (snapshot) => {
            setVoucherRequests(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
            setVouchersError(null);
        }, (error) => {
            console.error("Voucher requests listener failed:", error);
            setVouchersError(error.message || error.code || 'Firestore');
        });

        return () => {
            unsubTasks();
            unsubVouchers();
        };
    }, []);

    const startProcessing = (id: string) =>
        setProcessingIds(prev => new Set(prev).add(id));
    const stopProcessing = (id: string) =>
        setProcessingIds(prev => {
            const next = new Set(prev);
            next.delete(id);
            return next;
        });
    const anyProcessing = processingIds.size > 0;

    const handleApprove = async (taskId: string) => {
        if (processingIds.has(taskId)) return;
        startProcessing(taskId);
        setFeedback(null);
        try {
            const approveFn = httpsCallable(functions, 'approveAndPayTask');
            const res = await approveFn({ taskId });
            const data = res.data as { success?: boolean; message?: string; simulated?: boolean } | null;
            if (data?.success !== true) {
                // The function can report a failed payout without throwing.
                setFeedback({ text: ta('appr.error', { message: data?.message || ta('appr.payoutFailed') }), isError: true });
            } else if (data.simulated === true) {
                setFeedback({ text: ta('appr.payoutSimulated'), isError: false });
            } else {
                setFeedback({ text: ta('appr.fundsReleased'), isError: false });
            }
        } catch (error: any) {
            console.error("Payout Failed:", error);
            setFeedback({ text: ta('appr.error', { message: error.message || 'Cloud Function' }), isError: true });
        } finally {
            stopProcessing(taskId);
        }
    };

    const handleVoucherAction = async (requestId: string, action: 'approve' | 'reject') => {
        if (processingIds.has(requestId)) return;
        startProcessing(requestId);
        setFeedback(null);
        try {
            const voucherFn = httpsCallable(functions, 'approveVoucherRequest');
            // The function expects the resulting status ('approved' | 'rejected'), not the verb.
            const res = await voucherFn({ requestId, action: action === 'approve' ? 'approved' : 'rejected' });
            const data = res.data as { voucherId?: string };
            if (action === 'approve') {
                setFeedback({
                    text: ta('appr.voucherApprovedMsg', { code: data?.voucherId || 'BON-OK' }),
                    isError: false,
                });
            } else {
                setFeedback({ text: ta('appr.voucherRejectedMsg'), isError: false });
            }
        } catch (error: any) {
            console.error("Voucher Action Failed:", error);
            setFeedback({ text: ta('appr.error', { message: error.message || 'Cloud Function' }), isError: true });
        } finally {
            stopProcessing(requestId);
        }
    };

    const handleCreateTask = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!taskTitle.trim()) return;
        const payoutAmount = Number(taskAmount);
        if (taskAmount.trim() === '' || !Number.isFinite(payoutAmount) || payoutAmount < 0) {
            setFeedback({ text: ta('appr.invalidAmount'), isError: true });
            return;
        }
        setCreatingTask(true);
        setFeedback(null);
        try {
            // A task belongs to one of the user's farms and goes to that farm's manager.
            if (!selectedFarm) {
                setFeedback({ text: ta('appr.noFarm'), isError: true });
                return;
            }
            const operatorId = selectedFarm.managerId;
            if (!operatorId) {
                setFeedback({ text: ta('appr.noOperator'), isError: true });
                return;
            }

            await addDoc(collection(db, 'tasks'), {
                title: taskTitle.trim(),
                description: taskDesc.trim() || taskTitle.trim(),
                farmId: selectedFarm.id,
                assignedTo: operatorId,
                status: 'pending',
                payoutAmount,
                payoutCurrency: taskCurrency,
                isPaid: false,
                evidence: [],
                dueDate: Date.now() + 7 * 24 * 60 * 60 * 1000,
                createdAt: Date.now(),
                updatedAt: Date.now(),
            });

            setTaskTitle('');
            setTaskDesc('');
            setShowNewTask(false);
            setFeedback({ text: ta('appr.taskCreatedSuccess'), isError: false });
        } catch (error: any) {
            setFeedback({ text: ta('appr.error', { message: error.message || 'Firestore' }), isError: true });
        } finally {
            setCreatingTask(false);
        }
    };

    return (
        <div className="h-full flex flex-col gap-6">
            <div className="flex items-center justify-between flex-wrap gap-4">
                <div>
                    <h2 className="text-2xl font-bold text-slate-800">{ta('dash.approvalsTitle')}</h2>
                    <p className="text-slate-500">{ta('appr.subtitle')}</p>
                </div>
                <div className="flex items-center gap-3">
                    <button
                        onClick={() => setShowNewTask(!showNewTask)}
                        className="px-4 py-2 rounded-lg bg-primary text-white font-bold text-sm hover:bg-primary-dark transition-colors shadow-sm"
                    >
                        {showNewTask ? t('common.cancel') : ta('appr.newTaskBtn')}
                    </button>
                    <div className="bg-white px-4 py-2 rounded-lg border border-slate-200 shadow-sm">
                        <span className="font-bold text-slate-800">{tasks.length}</span>
                        <span className="text-slate-500 ml-2">{ta('appr.tasksWaiting')}</span>
                    </div>
                    <div className="bg-purple-50 px-4 py-2 rounded-lg border border-purple-200 shadow-sm">
                        <span className="text-purple-700 font-bold text-xs">{ta('appr.aiScoring')}</span>
                        <span className="text-purple-500 ml-1 text-xs">{ta('appr.aiActive')}</span>
                    </div>
                </div>
            </div>

            {feedback && (
                <div className={`px-4 py-3 rounded-xl border text-sm font-medium flex justify-between items-center ${
                    feedback.isError ? 'bg-danger-soft text-danger border-red-200' : 'bg-primary-faint text-primary border-primary-soft'
                }`}>
                    <span>{feedback.text}</span>
                    <button onClick={() => setFeedback(null)} className="text-xs underline ml-4">OK</button>
                </div>
            )}

            {/* New Task Form */}
            {showNewTask && (
                <form onSubmit={handleCreateTask} className="bg-white rounded-2xl p-6 shadow-sm border border-primary-soft space-y-4">
                    <h3 className="font-bold text-slate-800 text-base">{ta('appr.createTaskTitle')}</h3>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <div className="md:col-span-2">
                            <label className="block text-xs font-bold text-slate-500 uppercase mb-1">{ta('appr.taskTitleLabel')}</label>
                            <input
                                type="text"
                                required
                                value={taskTitle}
                                onChange={e => setTaskTitle(e.target.value)}
                                placeholder="ex: Sarclage de la parcelle nord (2 ha)"
                                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                            />
                        </div>
                        <div className="flex gap-2">
                            <div className="flex-1">
                                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">{ta('appr.taskAmountLabel')}</label>
                                <input
                                    type="number"
                                    min="0"
                                    required
                                    value={taskAmount}
                                    onChange={e => setTaskAmount(e.target.value)}
                                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-mono"
                                />
                            </div>
                            <div className="w-28">
                                <label className="block text-xs font-bold text-slate-500 uppercase mb-1">{ta('appr.taskCurrencyLabel')}</label>
                                <select
                                    value={taskCurrency}
                                    onChange={e => setTaskCurrency(e.target.value as 'CDF' | 'XOF')}
                                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm font-bold"
                                >
                                    <option value="CDF">FC (CDF)</option>
                                    <option value="XOF">FCFA (XOF)</option>
                                </select>
                            </div>
                        </div>
                    </div>
                    <div className="flex gap-4 items-end flex-wrap">
                        <div className="w-56">
                            <label className="block text-xs font-bold text-slate-500 uppercase mb-1">{ta('appr.taskFarmLabel')}</label>
                            <select
                                value={selectedFarm?.id ?? ''}
                                onChange={e => setTaskFarmId(e.target.value)}
                                disabled={farms.length === 0}
                                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                            >
                                {farms.length === 0 && (
                                    <option value="">{farmsLoading ? t('common.loading') : ta('appr.noFarmOption')}</option>
                                )}
                                {farms.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                            </select>
                        </div>
                        <div className="flex-1 min-w-[220px]">
                            <label className="block text-xs font-bold text-slate-500 uppercase mb-1">{ta('appr.taskDescLabel')}</label>
                            <input
                                type="text"
                                value={taskDesc}
                                onChange={e => setTaskDesc(e.target.value)}
                                placeholder="Instructions détaillées et preuves attendues (photos GPS, témoin vidéo)..."
                                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                            />
                        </div>
                        <button
                            type="submit"
                            disabled={creatingTask || !selectedFarm}
                            className="px-6 py-2 bg-primary hover:bg-primary-dark text-white font-bold rounded-lg text-sm disabled:opacity-50"
                        >
                            {creatingTask ? ta('appr.processing') : ta('appr.taskCreateSubmit')}
                        </button>
                    </div>
                </form>
            )}

            {/* Tasks Table */}
            <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
                {tasksError ? (
                    <div className="p-8 text-center text-sm font-medium text-danger bg-danger-soft">
                        {ta('appr.tasksLoadError', { message: tasksError })}
                    </div>
                ) : tasks.length === 0 ? (
                    <div className="py-12 flex flex-col items-center justify-center text-slate-400">
                        <span className="text-5xl mb-3">✅</span>
                        <p>{ta('appr.allCaughtUp')}</p>
                    </div>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full text-left">
                            <thead className="bg-slate-50 border-b border-slate-200">
                                <tr>
                                    <th className="p-4 text-xs font-bold text-slate-500 uppercase tracking-wider">{ta('appr.colTask')}</th>
                                    <th className="p-4 text-xs font-bold text-slate-500 uppercase tracking-wider">{ta('appr.colAssigned')}</th>
                                    <th className="p-4 text-xs font-bold text-slate-500 uppercase tracking-wider">{ta('appr.colEvidence')}</th>
                                    <th className="p-4 text-xs font-bold text-slate-500 uppercase tracking-wider">{ta('appr.colScore')}</th>
                                    <th className="p-4 text-xs font-bold text-slate-500 uppercase tracking-wider">{ta('appr.colAmount')}</th>
                                    <th className="p-4 text-xs font-bold text-slate-500 uppercase tracking-wider">{ta('appr.colAction')}</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                                {tasks.map(task => {
                                    const ai = computeAIConfidence(task);
                                    const badge = getConfidenceBadge(ai.score);
                                    const isHighConfidence = ai.score >= 90;
                                    const statusDisplay = getTaskStatusDisplay((task.status ?? 'in_review') as TaskStatus, locale);
                                    const isExpanded = expandedTaskId === task.id;
                                    const evidenceList = Array.isArray(task.evidence) ? task.evidence : [];

                                    return (
                                        <React.Fragment key={task.id}>
                                            <tr className={`hover:bg-slate-50 transition-colors ${isHighConfidence ? 'bg-primary-faint/50' : ''}`}>
                                                <td className="p-4">
                                                    <div className="flex items-center gap-2">
                                                        <p className="font-bold text-slate-800">{task.title}</p>
                                                        <span
                                                            className="px-2 py-0.5 rounded-full text-[10px] font-bold whitespace-nowrap"
                                                            style={{ color: statusDisplay.color, backgroundColor: statusDisplay.bgColor }}
                                                        >
                                                            {statusDisplay.label}
                                                        </span>
                                                    </div>
                                                    <p className="text-xs text-slate-500 truncate max-w-[240px]">{task.description}</p>
                                                </td>
                                                <td className="p-4">
                                                    <div className="flex items-center gap-2">
                                                        <div className="w-6 h-6 rounded-full bg-slate-200 flex items-center justify-center text-xs">OP</div>
                                                        <span className="text-sm text-slate-700">{task.assignedTo}</span>
                                                    </div>
                                                </td>
                                                <td className="p-4">
                                                    <div className="flex items-center gap-2">
                                                        <span className="text-sm text-slate-700">{ta('appr.items', { count: evidenceList.length })}</span>
                                                        {(task.geojson || task.realityBoundary) && (
                                                            <span className="text-xs bg-info-soft text-info px-2 py-0.5 rounded font-semibold">GeoJSON</span>
                                                        )}
                                                        {evidenceList.length > 0 && (
                                                            <button
                                                                type="button"
                                                                onClick={() => setExpandedTaskId(isExpanded ? null : task.id)}
                                                                className="text-xs text-primary font-semibold underline ml-1"
                                                            >
                                                                {isExpanded ? ta('appr.hideEvidence') : ta('appr.viewEvidence')}
                                                            </button>
                                                        )}
                                                    </div>
                                                </td>
                                                <td className="p-4">
                                                    <div className="flex flex-col gap-1">
                                                        <span className={`px-2 py-1 rounded-full text-xs font-bold border inline-flex items-center gap-1 ${badge.color}`}>
                                                            {badge.icon} {ai.score}% {ta(badge.labelKey)}
                                                        </span>
                                                        <div className="text-[10px] text-slate-400 max-w-[160px]">
                                                            {ai.reasons.slice(0, 2).map(r => ta(r.key, r.params)).join(' • ')}
                                                        </div>
                                                    </div>
                                                </td>
                                                <td className="p-4 font-mono font-bold text-slate-800">
                                                    {formatMoney(task.payoutAmount || 0, asCurrency(task.payoutCurrency))}
                                                </td>
                                                <td className="p-4">
                                                    {isHighConfidence ? (
                                                        <button
                                                            onClick={() => handleApprove(task.id)}
                                                            disabled={anyProcessing}
                                                            className={`px-4 py-2 rounded-lg font-bold text-sm text-white shadow-md transition-all ${processingIds.has(task.id)
                                                                ? 'bg-slate-400 cursor-wait'
                                                                : 'bg-gradient-to-r from-primary-bright to-primary hover:from-primary hover:to-primary-dark hover:shadow-lg ring-2 ring-primary-soft'
                                                                }`}
                                                        >
                                                            {processingIds.has(task.id) ? ta('appr.processing') : ta('appr.oneClickPay')}
                                                        </button>
                                                    ) : (
                                                        <button
                                                            onClick={() => handleApprove(task.id)}
                                                            disabled={anyProcessing}
                                                            className={`px-4 py-2 rounded-lg font-bold text-sm text-white shadow-md transition-all ${processingIds.has(task.id)
                                                                ? 'bg-slate-400 cursor-wait'
                                                                : 'bg-primary hover:bg-primary-dark hover:shadow-lg'
                                                                }`}
                                                        >
                                                            {processingIds.has(task.id) ? ta('appr.processing') : t('task.approvePay')}
                                                        </button>
                                                    )}
                                                </td>
                                            </tr>
                                            {isExpanded && (
                                                <tr className="bg-slate-50/80">
                                                    <td colSpan={6} className="p-4 border-t border-slate-100">
                                                        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
                                                            {evidenceList.map((ev: any, idx: number) => {
                                                                const mediaUrl = ev.photoUrl || ev.videoUrl || ev.url;
                                                                const isVideo = Boolean(ev.videoUrl || ev.type === 'video');
                                                                return (
                                                                    <div key={idx} className="bg-white p-3 rounded-xl border border-slate-200 shadow-xs space-y-2">
                                                                        <div className="flex justify-between items-center text-xs text-slate-500">
                                                                            <span className="font-bold text-slate-700">
                                                                                {isVideo ? '🎥 Témoin vidéo' : '📷 Preuve photo'} #{idx + 1}
                                                                            </span>
                                                                            {ev.timestamp && (
                                                                                <span>{new Date(ev.timestamp).toLocaleDateString(locale === 'fr' ? 'fr-FR' : 'en-US')}</span>
                                                                            )}
                                                                        </div>
                                                                        {mediaUrl && !isVideo && (
                                                                            <a href={mediaUrl} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-lg border border-slate-100">
                                                                                <img src={mediaUrl} alt={`Preuve ${idx + 1}`} className="w-full h-32 object-cover" />
                                                                            </a>
                                                                        )}
                                                                        {mediaUrl && isVideo && (
                                                                            <a href={mediaUrl} target="_blank" rel="noreferrer" className="block text-xs text-info underline font-medium">
                                                                                Ouvrir la vidéo témoin
                                                                            </a>
                                                                        )}
                                                                        {ev.witnessName && (
                                                                            <p className="text-xs text-slate-600">👤 Témoin : <strong>{ev.witnessName}</strong></p>
                                                                        )}
                                                                        {ev.gpsLocation && (
                                                                            <p className="text-[11px] font-mono text-slate-500">
                                                                                📍 GPS : {Number(ev.gpsLocation.latitude).toFixed(5)}, {Number(ev.gpsLocation.longitude).toFixed(5)}
                                                                            </p>
                                                                        )}
                                                                    </div>
                                                                );
                                                            })}
                                                        </div>
                                                    </td>
                                                </tr>
                                            )}
                                        </React.Fragment>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            {/* Supplier Voucher Requests Section */}
            <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
                <div className="p-5 border-b border-slate-200 flex items-center justify-between">
                    <div>
                        <h3 className="text-lg font-bold text-slate-800">{ta('appr.voucherSectionTitle')}</h3>
                        <p className="text-xs text-slate-500">{ta('appr.voucherSubtitle')}</p>
                    </div>
                    <span className="px-3 py-1 rounded-full bg-construction-soft text-construction text-xs font-bold">
                        {voucherRequests.length} {ta('appr.vouchersWaiting')}
                    </span>
                </div>

                {vouchersError ? (
                    <div className="p-8 text-center text-sm font-medium text-danger bg-danger-soft">
                        {ta('appr.vouchersLoadError', { message: vouchersError })}
                    </div>
                ) : voucherRequests.length === 0 ? (
                    <div className="p-8 text-center text-sm text-slate-400">
                        {ta('appr.noVouchers')}
                    </div>
                ) : (
                    <div className="divide-y divide-slate-100">
                        {voucherRequests.map(req => {
                            // Mobile app writes requestedBy / purpose / restrictedTo[];
                            // older or seeded docs use operatorId / description / category.
                            const categories: string[] = Array.isArray(req.restrictedTo) && req.restrictedTo.length > 0
                                ? req.restrictedTo.map(String)
                                : req.category ? [String(req.category)] : [];
                            const isProcessing = processingIds.has(req.id);
                            return (
                                <div key={req.id} className="p-4 flex flex-wrap items-center justify-between gap-4 hover:bg-slate-50">
                                    <div className="space-y-1">
                                        <div className="flex flex-wrap items-center gap-2">
                                            {categories.map(cat => (
                                                <span key={cat} className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-construction-soft text-construction uppercase">
                                                    {cat}
                                                </span>
                                            ))}
                                            <span className="font-bold text-slate-800">
                                                {formatMoney(Number(req.amount || 0), asCurrency(req.currency))}
                                            </span>
                                        </div>
                                        <p className="text-sm text-slate-600">{req.purpose || req.description}</p>
                                        <p className="text-xs text-slate-400">
                                            {ta('appr.voucherMeta', {
                                                operator: req.requestedBy || req.operatorId || '—',
                                                project: farmName(req.farmId),
                                            })}
                                        </p>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <button
                                            onClick={() => handleVoucherAction(req.id, 'reject')}
                                            disabled={isProcessing}
                                            className="px-4 py-2 rounded-lg text-xs font-bold border border-red-200 text-danger hover:bg-red-50 disabled:opacity-50"
                                        >
                                            {ta('appr.voucherReject')}
                                        </button>
                                        <button
                                            onClick={() => handleVoucherAction(req.id, 'approve')}
                                            disabled={isProcessing}
                                            className="px-4 py-2 rounded-lg text-xs font-bold bg-primary text-white hover:bg-primary-dark shadow-sm disabled:opacity-50"
                                        >
                                            {isProcessing ? ta('appr.processing') : ta('appr.voucherApprove')}
                                        </button>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>
        </div>
    );
}

