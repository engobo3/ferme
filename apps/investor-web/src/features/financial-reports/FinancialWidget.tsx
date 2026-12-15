// web/components/FinancialWidget.tsx
"use client";
import { useEffect, useState } from 'react';
import { collection, onSnapshot, query, doc } from 'firebase/firestore';
import { formatMoneyCompact, type CurrencyCode } from '@diaspora-trust/core-logic';
import { useI18n } from '@diaspora-trust/shared-ui';
import { db } from '../../lib/firebase';
import { useAppT } from '../../lib/i18n';

interface FinancialWidgetProps {
    userId: string;
    auditMode: boolean;
    setAuditMode: (mode: boolean) => void;
}

/** Firestore stores currency as a loose string; clamp to a known code (CDF default). */
function asCurrency(value: unknown): CurrencyCode {
    return value === 'XOF' || value === 'USD' ? value : 'CDF';
}

/** Read a { CDF: n, XOF: n } map from Firestore; null when the profile has none. */
function readAmounts(raw: unknown): Partial<Record<CurrencyCode, number>> | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const out: Partial<Record<CurrencyCode, number>> = {};
    for (const [currency, value] of Object.entries(raw as Record<string, unknown>)) {
        const n = Number(value);
        if ((currency === 'CDF' || currency === 'XOF' || currency === 'USD') && Number.isFinite(n)) {
            out[currency] = n;
        }
    }
    return out;
}

export default function FinancialWidget({ userId, auditMode, setAuditMode }: FinancialWidgetProps) {
    const { t } = useI18n();
    const { ta } = useAppT();
    const [stats, setStats] = useState<{
        /** Amounts per currency: a wallet never mixes CDF and XOF. */
        invested: Partial<Record<CurrencyCode, number>>;
        balances: Partial<Record<CurrencyCode, number>>;
        activeTasks: number;
        /** null until the first tasks snapshot arrives (neutral loading state). */
        completionPercent: number | null;
    }>({
        invested: {},
        balances: {},
        activeTasks: 0,
        completionPercent: null,
    });
    // The investor's own currency, from their users doc (CDF only when nothing is set).
    const [userCurrency, setUserCurrency] = useState<CurrencyCode>('CDF');
    // Payouts grouped by currency — Kinshasa tasks pay in CDF, Cotonou in XOF.
    const [payoutsByCurrency, setPayoutsByCurrency] = useState<Partial<Record<CurrencyCode, number>>>({});
    const [loadError, setLoadError] = useState(false);

    useEffect(() => {
        const unsubUser = onSnapshot(doc(db, 'users', userId), (userDoc) => {
            if (userDoc.exists()) {
                const data = userDoc.data();
                // An explicit currency wins; otherwise derive it from the region.
                const region = typeof data.region === 'string' ? data.region.toLowerCase() : '';
                const home: CurrencyCode =
                    data.currency ? asCurrency(data.currency) : region === 'cotonou' ? 'XOF' : 'CDF';
                setUserCurrency(home);
                // Per-currency maps are the source of truth; older profiles only
                // have one number, which is in the investor's home currency.
                setStats(prev => ({
                    ...prev,
                    balances: readAmounts(data.balances) ?? { [home]: Number(data.availableBalance) || 0 },
                    invested: readAmounts(data.investedByCurrency) ?? { [home]: Number(data.totalInvested) || 0 },
                }));
            }
        }, (error) => {
            console.error('FinancialWidget user listener failed:', error);
            setLoadError(true);
        });

        const q = query(collection(db, 'tasks'));
        const unsubTasks = onSnapshot(q, (snapshot) => {
            let active = 0;
            let completed = 0;
            const total = snapshot.size;
            const payouts: Partial<Record<CurrencyCode, number>> = {};
            snapshot.forEach(d => {
                const data = d.data();
                if (data.status === 'pending' || data.status === 'in_review') active++;
                if (data.status === 'completed') {
                    completed++;
                    // Only money that actually left counts as released.
                    if (data.isPaid === true && data.payoutAmount) {
                        const currency = asCurrency(data.payoutCurrency);
                        payouts[currency] = (payouts[currency] || 0) + data.payoutAmount;
                    }
                }
            });
            const completionPercent = total > 0 ? Math.round((completed / total) * 100) : 0;
            setStats(prev => ({ ...prev, activeTasks: active, completionPercent }));
            setPayoutsByCurrency(payouts);
        }, (error) => {
            console.error('FinancialWidget tasks listener failed:', error);
            setLoadError(true);
        });
        return () => {
            unsubUser();
            unsubTasks();
        };
    }, [userId]);

    const payoutEntries = Object.entries(payoutsByCurrency) as [CurrencyCode, number][];

    return (
        <div className="bg-white rounded-xl shadow-lg border border-slate-200 overflow-hidden">
            {/* Header */}
            <div className="bg-slate-900 px-6 py-4 border-b border-slate-800 flex justify-between items-center">
                <h2 className="text-white font-bold text-sm uppercase tracking-widest">{ta('fin.portfolioPerformance')}</h2>
                {/* No ROI is computed yet — say so rather than show a made-up figure. */}
                <span className="text-slate-500 text-xs">{ta('fin.roiUnavailable')}</span>
            </div>

            {loadError && (
                <div className="px-6 py-2 bg-danger-soft text-danger text-xs font-medium" role="alert">
                    {ta('fin.loadError')}
                </div>
            )}

            {/* Main Stats */}
            <div className="p-6 grid grid-cols-2 gap-6">
                <div>
                    <p className="text-slate-500 text-xs font-bold uppercase mb-1">{t('money.invested')}</p>
                    <AmountList amounts={stats.invested} home={userCurrency} />
                </div>
                <div>
                    <p className="text-slate-500 text-xs font-bold uppercase mb-1">{t('money.available')}</p>
                    <AmountList amounts={stats.balances} home={userCurrency} />
                </div>
            </div>

            {/* Payouts released, grouped by currency */}
            <div className="px-6 pb-4">
                <p className="text-slate-500 text-xs font-bold uppercase mb-1">{ta('fin.payoutsReleased')}</p>
                {payoutEntries.length === 0 ? (
                    <p className="text-sm font-bold text-slate-700">{formatMoneyCompact(0, userCurrency)}</p>
                ) : (
                    <div className="flex flex-wrap gap-x-4 gap-y-1">
                        {payoutEntries.map(([currency, amount]) => (
                            <p key={currency} className="text-sm font-bold text-slate-700">
                                {formatMoneyCompact(amount, currency)}
                            </p>
                        ))}
                    </div>
                )}
            </div>

            {/* Mini Chart / Ticker */}
            <div className="px-6 py-4 bg-slate-50 border-t border-slate-100">
                <div className="flex justify-between items-center text-xs mb-2">
                    <span className="text-slate-500 font-bold">{ta('fin.activeDeployments')}</span>
                    <span className="bg-info-soft text-info px-2 py-0.5 rounded-full font-bold">{ta('fin.teams', { count: stats.activeTasks })}</span>
                </div>
                {stats.completionPercent === null ? (
                    <div
                        className={`w-full bg-slate-200 h-2 rounded-full ${loadError ? '' : 'animate-pulse'}`}
                        title={loadError ? ta('fin.loadError') : t('common.loading')}
                    />
                ) : (
                    <div className="w-full bg-slate-200 h-2 rounded-full overflow-hidden">
                        <div
                            className="bg-info h-full transition-all"
                            style={{ width: `${stats.completionPercent}%` }}
                            title={ta('fin.deployed', { percent: stats.completionPercent })}
                        />
                    </div>
                )}
            </div>

            {/* Actions */}
            <div className="p-4 border-t border-slate-100">
                <button
                    onClick={() => setAuditMode(!auditMode)}
                    className={`w-full py-3 rounded-lg font-bold text-sm transition-all flex items-center justify-center gap-2 ${auditMode
                        ? 'bg-primary text-white shadow-lg shadow-primary-soft'
                        : 'bg-white border-2 border-slate-100 text-slate-600 hover:bg-slate-50'
                        }`}
                >
                    {auditMode ? ta('fin.auditOn') : ta('fin.auditToggle')}
                </button>
            </div>
        </div>
    );
}

/** One line per currency held; the home currency always shows, others only when non-zero. */
function AmountList({ amounts, home }: { amounts: Partial<Record<CurrencyCode, number>>; home: CurrencyCode }) {
    const entries = (Object.entries(amounts) as [CurrencyCode, number][])
        .filter(([currency, amount]) => currency === home || amount !== 0)
        .sort(([a], [b]) => (a === home ? -1 : b === home ? 1 : a.localeCompare(b)));
    const rows: [CurrencyCode, number][] = entries.length > 0 ? entries : [[home, 0]];
    return (
        <div>
            {rows.map(([currency, amount], i) => (
                <p key={currency} className={i === 0 ? 'text-2xl font-bold text-slate-900' : 'text-sm font-bold text-slate-600'}>
                    {formatMoneyCompact(amount, currency)}
                </p>
            ))}
        </div>
    );
}
