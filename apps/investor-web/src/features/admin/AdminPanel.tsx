"use client";
import React, { useEffect, useMemo, useState } from 'react';
import {
    addDoc, arrayUnion, collection, doc, onSnapshot, query, updateDoc, where,
} from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { formatMoney } from '@diaspora-trust/core-logic';
import { db, functions } from '../../lib/firebase';
import { useAppT } from '../../lib/i18n';
import { useFarms } from '../../lib/useFarms';

interface UserRow {
    id: string;
    displayName: string;
    email: string;
    role: string;
    accountStatus: string;
    approvedByAdmin: boolean;
    businessName: string;
    phoneNumber: string;
    createdAt: number;
}

interface HeldPayout {
    id: string;
    amount: number;
    currency: string;
    recipient: string;
    relatedId: string;
    userId: string;
    failureReason: string;
    createdAt: number;
}

type Region = 'kinshasa' | 'cotonou';
type ResolveAction = 'check' | 'mark_paid' | 'mark_failed';

/**
 * Administration: activate new accounts, settle payouts that are on hold,
 * and create farms / assign their investor and manager. Admin-only — the
 * Firestore rules and Cloud Functions enforce it; this screen is just the UI.
 */
export default function AdminPanel() {
    const { ta, locale } = useAppT();
    const { farms } = useFarms();
    const [users, setUsers] = useState<UserRow[]>([]);
    const [held, setHeld] = useState<HeldPayout[]>([]);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [busy, setBusy] = useState<Set<string>>(() => new Set());
    const [feedback, setFeedback] = useState<{ text: string; isError: boolean } | null>(null);
    const [regionChoice, setRegionChoice] = useState<Record<string, Region>>({});

    // New farm form
    const [farmName, setFarmName] = useState('');
    const [farmRegion, setFarmRegion] = useState<Region>('kinshasa');
    const [farmOwner, setFarmOwner] = useState('');
    const [farmManager, setFarmManager] = useState('');
    const [farmLat, setFarmLat] = useState('');
    const [farmLng, setFarmLng] = useState('');

    const dateLocale = locale === 'fr' ? 'fr-FR' : 'en-US';

    useEffect(() => {
        const onError = (err: { message?: string; code?: string }) => {
            console.error('Admin listener failed:', err);
            setLoadError(err.message || err.code || 'Firestore');
        };
        const unsubUsers = onSnapshot(collection(db, 'users'), (snap) => {
            setUsers(snap.docs.map(d => {
                const data = d.data();
                return {
                    id: d.id,
                    displayName: String(data.displayName ?? ''),
                    email: String(data.email ?? ''),
                    role: String(data.role ?? ''),
                    accountStatus: String(data.accountStatus ?? 'active'),
                    approvedByAdmin: data.approvedByAdmin === true,
                    businessName: String(data.businessName ?? ''),
                    phoneNumber: String(data.phoneNumber ?? ''),
                    createdAt: Number(data.createdAt) || 0,
                };
            }));
        }, onError);
        const unsubHeld = onSnapshot(
            query(collection(db, 'transactions'), where('status', '==', 'pending_reconciliation')),
            (snap) => {
                setHeld(snap.docs.map(d => {
                    const data = d.data();
                    return {
                        id: d.id,
                        amount: Number(data.amount) || 0,
                        currency: String(data.currency ?? 'CDF'),
                        recipient: String(data.recipient ?? ''),
                        relatedId: String(data.relatedId ?? ''),
                        userId: String(data.userId ?? ''),
                        failureReason: String(data.failureReason ?? ''),
                        createdAt: Number(data.createdAt) || 0,
                    };
                }));
            },
            onError,
        );
        return () => { unsubUsers(); unsubHeld(); };
    }, []);

    const pendingFunders = useMemo(() => users.filter(u => u.accountStatus === 'pending'), [users]);
    const pendingSuppliers = useMemo(
        () => users.filter(u => u.role === 'supplier' && !u.approvedByAdmin && u.accountStatus === 'active'),
        [users],
    );
    const funders = useMemo(
        () => users.filter(u => (u.role === 'funder' || u.role === 'admin') && u.accountStatus === 'active'),
        [users],
    );
    const operators = useMemo(() => users.filter(u => u.role === 'operator'), [users]);
    const userLabel = (id: string) => {
        const u = users.find(x => x.id === id);
        return u ? (u.displayName || u.businessName || u.email || id) : (id || '—');
    };

    const run = async (key: string, work: () => Promise<string>) => {
        if (busy.has(key)) return;
        setBusy(prev => new Set(prev).add(key));
        setFeedback(null);
        try {
            setFeedback({ text: await work(), isError: false });
        } catch (err: any) {
            console.error('Admin action failed:', err);
            setFeedback({ text: ta('appr.error', { message: err?.message || '?' }), isError: true });
        } finally {
            setBusy(prev => {
                const next = new Set(prev);
                next.delete(key);
                return next;
            });
        }
    };

    const activateFunder = (u: UserRow) => run(u.id, async () => {
        await updateDoc(doc(db, 'users', u.id), {
            accountStatus: 'active',
            region: regionChoice[u.id] ?? 'kinshasa',
            updatedAt: Date.now(),
        });
        return ta('admin.accountActivated', { name: u.displayName || u.email });
    });

    const refuseAccount = (u: UserRow) => {
        if (!window.confirm(ta('admin.confirmRefuse', { name: u.displayName || u.businessName || u.email }))) return;
        void run(u.id, async () => {
            await updateDoc(doc(db, 'users', u.id), { accountStatus: 'suspended', updatedAt: Date.now() });
            return ta('admin.accountRefused');
        });
    };

    const approveSupplier = (u: UserRow) => run(u.id, async () => {
        await updateDoc(doc(db, 'users', u.id), { approvedByAdmin: true, updatedAt: Date.now() });
        return ta('admin.supplierApproved', { name: u.businessName || u.displayName });
    });

    const resolvePayout = (p: HeldPayout, action: ResolveAction) => {
        if (action !== 'check') {
            const question = action === 'mark_paid' ? 'admin.confirmMarkPaid' : 'admin.confirmMarkFailed';
            if (!window.confirm(ta(question, { amount: formatMoney(p.amount, p.currency) }))) return;
        }
        void run(p.id, async () => {
            const fn = httpsCallable(functions, 'resolveHeldPayout');
            const res = await fn({ payoutId: p.id, action });
            const result = (res.data as { result?: string } | null)?.result;
            if (result === 'confirmed') return ta('admin.payoutConfirmed');
            if (result === 'refunded') return ta('admin.payoutRefunded');
            return ta('admin.payoutStillOpen');
        });
    };

    const createFarm = (e: React.FormEvent) => {
        e.preventDefault();
        const lat = Number(farmLat);
        const lng = Number(farmLng);
        const hasLocation = farmLat.trim() !== '' && farmLng.trim() !== ''
            && Number.isFinite(lat) && Number.isFinite(lng)
            && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
        if (!farmName.trim() || !farmOwner) return;
        if ((farmLat.trim() !== '' || farmLng.trim() !== '') && !hasLocation) {
            setFeedback({ text: ta('admin.badCoordinates'), isError: true });
            return;
        }
        void run('new-farm', async () => {
            const ref = await addDoc(collection(db, 'farms'), {
                name: farmName.trim(),
                region: farmRegion,
                ownerId: farmOwner,
                managerId: farmManager,
                ...(hasLocation ? { location: { latitude: lat, longitude: lng } } : {}),
                sizeHectares: 0,
                cropType: '',
                status: 'active',
                createdAt: Date.now(),
            });
            if (farmManager) {
                await updateDoc(doc(db, 'users', farmManager), { farmIds: arrayUnion(ref.id) });
            }
            setFarmName('');
            setFarmLat('');
            setFarmLng('');
            return ta('admin.farmCreated', { name: farmName.trim() });
        });
    };

    const reassignFarm = (farmId: string, field: 'ownerId' | 'managerId', value: string) =>
        run(`${farmId}-${field}`, async () => {
            await updateDoc(doc(db, 'farms', farmId), { [field]: value });
            if (field === 'managerId' && value) {
                await updateDoc(doc(db, 'users', value), { farmIds: arrayUnion(farmId) });
            }
            return ta('admin.farmUpdated');
        });

    const card = 'bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden';
    const head = 'p-5 border-b border-slate-200';
    const empty = 'p-6 text-center text-sm text-slate-400';
    const btn = 'px-3 py-1.5 rounded-lg text-xs font-bold disabled:opacity-50';
    const input = 'w-full px-3 py-2 border border-slate-300 rounded-lg text-sm';
    const label = 'block text-xs font-bold text-slate-500 uppercase mb-1';

    return (
        <div className="flex flex-col gap-6">
            <div>
                <h2 className="text-2xl font-bold text-slate-800">{ta('admin.title')}</h2>
                <p className="text-slate-500">{ta('admin.subtitle')}</p>
            </div>

            {loadError && (
                <div className="px-4 py-3 rounded-xl border text-sm font-medium bg-danger-soft text-danger border-red-200" role="alert">
                    {ta('admin.loadError', { message: loadError })}
                </div>
            )}
            {feedback && (
                <div className={`px-4 py-3 rounded-xl border text-sm font-medium flex justify-between items-center ${
                    feedback.isError ? 'bg-danger-soft text-danger border-red-200' : 'bg-primary-faint text-primary border-primary-soft'
                }`}>
                    <span>{feedback.text}</span>
                    <button onClick={() => setFeedback(null)} className="text-xs underline ml-4">OK</button>
                </div>
            )}

            {/* Accounts awaiting a decision */}
            <section className={card}>
                <div className={head}>
                    <h3 className="text-lg font-bold text-slate-800">{ta('admin.accountsTitle')}</h3>
                    <p className="text-xs text-slate-500">{ta('admin.accountsSubtitle')}</p>
                </div>
                {pendingFunders.length === 0 && pendingSuppliers.length === 0 ? (
                    <p className={empty}>{ta('admin.noAccounts')}</p>
                ) : (
                    <div className="divide-y divide-slate-100">
                        {pendingFunders.map(u => (
                            <div key={u.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                                <div>
                                    <p className="font-bold text-slate-800">{u.displayName || u.email}</p>
                                    <p className="text-xs text-slate-500">
                                        {ta('admin.roleFunder')} • {u.email}
                                        {u.createdAt > 0 && ` • ${new Date(u.createdAt).toLocaleDateString(dateLocale)}`}
                                    </p>
                                </div>
                                <div className="flex items-center gap-2">
                                    <select
                                        aria-label={ta('admin.regionLabel')}
                                        value={regionChoice[u.id] ?? 'kinshasa'}
                                        onChange={e => setRegionChoice(prev => ({ ...prev, [u.id]: e.target.value as Region }))}
                                        className="px-2 py-1.5 border border-slate-300 rounded-lg text-xs"
                                    >
                                        <option value="kinshasa">Kinshasa (CDF)</option>
                                        <option value="cotonou">Cotonou (XOF)</option>
                                    </select>
                                    <button onClick={() => refuseAccount(u)} disabled={busy.has(u.id)}
                                        className={`${btn} border border-red-200 text-danger hover:bg-red-50`}>
                                        {ta('admin.refuse')}
                                    </button>
                                    <button onClick={() => activateFunder(u)} disabled={busy.has(u.id)}
                                        className={`${btn} bg-primary text-white hover:bg-primary-dark`}>
                                        {ta('admin.activate')}
                                    </button>
                                </div>
                            </div>
                        ))}
                        {pendingSuppliers.map(u => (
                            <div key={u.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                                <div>
                                    <p className="font-bold text-slate-800">{u.businessName || u.displayName || u.id}</p>
                                    <p className="text-xs text-slate-500">
                                        {ta('admin.roleSupplier')}{u.phoneNumber && ` • ${u.phoneNumber}`}
                                    </p>
                                </div>
                                <div className="flex items-center gap-2">
                                    <button onClick={() => refuseAccount(u)} disabled={busy.has(u.id)}
                                        className={`${btn} border border-red-200 text-danger hover:bg-red-50`}>
                                        {ta('admin.refuse')}
                                    </button>
                                    <button onClick={() => approveSupplier(u)} disabled={busy.has(u.id)}
                                        className={`${btn} bg-primary text-white hover:bg-primary-dark`}>
                                        {ta('admin.approveSupplier')}
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </section>

            {/* Payouts whose outcome is unknown */}
            <section className={card}>
                <div className={head}>
                    <h3 className="text-lg font-bold text-slate-800">{ta('admin.heldTitle')}</h3>
                    <p className="text-xs text-slate-500">{ta('admin.heldSubtitle')}</p>
                </div>
                {held.length === 0 ? (
                    <p className={empty}>{ta('admin.noHeld')}</p>
                ) : (
                    <div className="divide-y divide-slate-100">
                        {held.map(p => (
                            <div key={p.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                                <div className="space-y-0.5">
                                    <p className="font-mono font-bold text-slate-800">
                                        {formatMoney(p.amount, p.currency)} → {p.recipient || '—'}
                                    </p>
                                    <p className="text-xs text-slate-500">
                                        {ta('admin.heldMeta', { funder: userLabel(p.userId), task: p.relatedId || '—' })}
                                        {p.createdAt > 0 && ` • ${new Date(p.createdAt).toLocaleString(dateLocale)}`}
                                    </p>
                                    {p.failureReason && <p className="text-xs text-danger">{p.failureReason}</p>}
                                </div>
                                <div className="flex items-center gap-2">
                                    <button onClick={() => resolvePayout(p, 'check')} disabled={busy.has(p.id)}
                                        className={`${btn} border border-slate-300 text-slate-700 hover:bg-slate-50`}>
                                        {ta('admin.checkProvider')}
                                    </button>
                                    <button onClick={() => resolvePayout(p, 'mark_failed')} disabled={busy.has(p.id)}
                                        className={`${btn} border border-red-200 text-danger hover:bg-red-50`}>
                                        {ta('admin.markFailed')}
                                    </button>
                                    <button onClick={() => resolvePayout(p, 'mark_paid')} disabled={busy.has(p.id)}
                                        className={`${btn} bg-primary text-white hover:bg-primary-dark`}>
                                        {ta('admin.markPaid')}
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </section>

            {/* Farms */}
            <section className={card}>
                <div className={head}>
                    <h3 className="text-lg font-bold text-slate-800">{ta('admin.farmsTitle')}</h3>
                    <p className="text-xs text-slate-500">{ta('admin.farmsSubtitle')}</p>
                </div>
                {farms.length === 0 ? (
                    <p className={empty}>{ta('admin.noFarms')}</p>
                ) : (
                    <div className="divide-y divide-slate-100">
                        {farms.map(f => (
                            <div key={f.id} className="p-4 grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
                                <div>
                                    <p className="font-bold text-slate-800">{f.name}</p>
                                    <p className="text-xs text-slate-500 font-mono">{f.id}{f.region && ` • ${f.region}`}</p>
                                </div>
                                <div>
                                    <label className={label}>{ta('admin.farmOwner')}</label>
                                    <select value={f.ownerId} className={input}
                                        disabled={busy.has(`${f.id}-ownerId`)}
                                        onChange={e => reassignFarm(f.id, 'ownerId', e.target.value)}>
                                        {!funders.some(u => u.id === f.ownerId) && (
                                            <option value={f.ownerId}>{userLabel(f.ownerId)}</option>
                                        )}
                                        {funders.map(u => <option key={u.id} value={u.id}>{userLabel(u.id)}</option>)}
                                    </select>
                                </div>
                                <div>
                                    <label className={label}>{ta('admin.farmManager')}</label>
                                    <select value={f.managerId} className={input}
                                        disabled={busy.has(`${f.id}-managerId`)}
                                        onChange={e => reassignFarm(f.id, 'managerId', e.target.value)}>
                                        {!operators.some(u => u.id === f.managerId) && (
                                            <option value={f.managerId}>{userLabel(f.managerId)}</option>
                                        )}
                                        {operators.map(u => <option key={u.id} value={u.id}>{userLabel(u.id)}</option>)}
                                    </select>
                                </div>
                            </div>
                        ))}
                    </div>
                )}

                <form onSubmit={createFarm} className="p-5 border-t border-slate-200 bg-slate-50 grid grid-cols-1 md:grid-cols-6 gap-3 items-end">
                    <div className="md:col-span-2">
                        <label className={label}>{ta('admin.farmName')}</label>
                        <input type="text" required value={farmName} onChange={e => setFarmName(e.target.value)} className={input} />
                    </div>
                    <div>
                        <label className={label}>{ta('admin.regionLabel')}</label>
                        <select value={farmRegion} onChange={e => setFarmRegion(e.target.value as Region)} className={input}>
                            <option value="kinshasa">Kinshasa</option>
                            <option value="cotonou">Cotonou</option>
                        </select>
                    </div>
                    <div>
                        <label className={label}>{ta('admin.farmOwner')}</label>
                        <select required value={farmOwner} onChange={e => setFarmOwner(e.target.value)} className={input}>
                            <option value="">—</option>
                            {funders.map(u => <option key={u.id} value={u.id}>{userLabel(u.id)}</option>)}
                        </select>
                    </div>
                    <div>
                        <label className={label}>{ta('admin.farmManager')}</label>
                        <select value={farmManager} onChange={e => setFarmManager(e.target.value)} className={input}>
                            <option value="">—</option>
                            {operators.map(u => <option key={u.id} value={u.id}>{userLabel(u.id)}</option>)}
                        </select>
                    </div>
                    <div className="flex gap-2">
                        <div className="flex-1">
                            <label className={label}>Lat.</label>
                            <input type="text" inputMode="decimal" value={farmLat} onChange={e => setFarmLat(e.target.value)} className={input} />
                        </div>
                        <div className="flex-1">
                            <label className={label}>Long.</label>
                            <input type="text" inputMode="decimal" value={farmLng} onChange={e => setFarmLng(e.target.value)} className={input} />
                        </div>
                    </div>
                    <div className="md:col-span-6">
                        <button type="submit" disabled={busy.has('new-farm') || !farmName.trim() || !farmOwner}
                            className="px-5 py-2 bg-primary hover:bg-primary-dark text-white font-bold rounded-lg text-sm disabled:opacity-50">
                            {ta('admin.createFarm')}
                        </button>
                    </div>
                </form>
            </section>
        </div>
    );
}
