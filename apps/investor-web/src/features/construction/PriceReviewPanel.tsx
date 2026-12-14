"use client";
import React, { useState, useEffect } from 'react';
import { collection, onSnapshot, query, orderBy } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { validatePrice, formatMoney } from '@diaspora-trust/core-logic';
import type { PriceBenchmark, MaterialCategory, CurrencyCode } from '@diaspora-trust/core-logic';
import { db, functions } from '../../lib/firebase';
import { useAppT } from '../../lib/i18n';

/**
 * 'recorded' | 'flagged' | 'flagged_low' are written by submitSupplierPrice;
 * 'pending' only appears on legacy/demo rows. All four still await a decision.
 */
type PriceStatus = 'pending' | 'recorded' | 'flagged' | 'flagged_low' | 'approved' | 'rejected';

const KNOWN_STATUSES: readonly PriceStatus[] = ['pending', 'recorded', 'flagged', 'flagged_low', 'approved', 'rejected'];

interface SupplierPriceEntry {
    id: string;
    supplierName: string;
    category: MaterialCategory;
    productName: string;
    unitPrice: number;
    unit: string;
    region: string;
    currency: CurrencyCode;
    submittedAt: number;
    status: PriceStatus;
    /** True for built-in sample rows that do not exist in Firestore. */
    isDemo: boolean;
}

const DEFAULT_SUBMISSIONS: SupplierPriceEntry[] = [
    { id: 'sp1', supplierName: 'Dépôt Kinshasa Central', category: 'cement', productName: 'Ciment Dangote 50kg', unitPrice: 5800, unit: 'sac', region: 'kinshasa', currency: 'CDF', submittedAt: Date.now() - 3600000, status: 'pending', isDemo: true },
    { id: 'sp2', supplierName: 'Dépôt Kinshasa Central', category: 'blocks', productName: 'Parpaings 15x20x40', unitPrice: 320, unit: 'pièce', region: 'kinshasa', currency: 'CDF', submittedAt: Date.now() - 7200000, status: 'pending', isDemo: true },
    { id: 'sp3', supplierName: 'Quincaillerie Maputo', category: 'rebar', productName: 'Fer à béton 12 mm', unitPrice: 12000, unit: 'barre', region: 'kinshasa', currency: 'CDF', submittedAt: Date.now() - 10800000, status: 'pending', isDemo: true },
    { id: 'sp4', supplierName: 'Ets Bukavu Matériaux', category: 'cement', productName: 'Ciment CimGabon 50kg', unitPrice: 3200, unit: 'sac', region: 'kinshasa', currency: 'CDF', submittedAt: Date.now() - 14400000, status: 'pending', isDemo: true },
    { id: 'sp5', supplierName: 'Fournisseur Express', category: 'roofing', productName: 'Tôle bac 3 m', unitPrice: 11500, unit: 'feuille', region: 'kinshasa', currency: 'CDF', submittedAt: Date.now() - 18000000, status: 'pending', isDemo: true },
];

const DEFAULT_BENCHMARKS: Record<string, PriceBenchmark> = {
    'cement': { materialCategory: 'cement', region: 'kinshasa', avgPrice: 5500, minPrice: 4800, maxPrice: 6200, currency: 'CDF', lastUpdated: Date.now(), sampleSize: 15 },
    'blocks': { materialCategory: 'blocks', region: 'kinshasa', avgPrice: 300, minPrice: 250, maxPrice: 380, currency: 'CDF', lastUpdated: Date.now(), sampleSize: 12 },
    'rebar': { materialCategory: 'rebar', region: 'kinshasa', avgPrice: 7000, minPrice: 6000, maxPrice: 8000, currency: 'CDF', lastUpdated: Date.now(), sampleSize: 8 },
    'roofing': { materialCategory: 'roofing', region: 'kinshasa', avgPrice: 11000, minPrice: 9500, maxPrice: 12500, currency: 'CDF', lastUpdated: Date.now(), sampleSize: 6 },
};

const RECOMMENDATION_STYLES = {
    approve: { bg: 'bg-primary-faint', border: 'border-primary-soft', text: 'text-primary', labelKey: 'const.approveBtn' as const },
    review: { bg: 'bg-construction-faint', border: 'border-construction-soft', text: 'text-construction', labelKey: 'const.pricesTab' as const },
    reject: { bg: 'bg-red-50', border: 'border-red-200', text: 'text-danger', labelKey: 'const.rejectBtn' as const },
};

/** Statuses that still need an approve/reject decision. */
function isActionable(status: PriceStatus): boolean {
    return status !== 'approved' && status !== 'rejected';
}

export function PriceReviewPanel() {
    const { ta } = useAppT();
    const [submissions, setSubmissions] = useState<SupplierPriceEntry[]>(DEFAULT_SUBMISSIONS);
    const [benchmarks, setBenchmarks] = useState<Record<string, PriceBenchmark>>(DEFAULT_BENCHMARKS);
    const [filter, setFilter] = useState<'all' | 'flagged' | 'approved'>('all');
    const [processingId, setProcessingId] = useState<string | null>(null);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [loadError, setLoadError] = useState(false);

    useEffect(() => {
        const unsubPrices = onSnapshot(
            query(collection(db, 'supplier_prices'), orderBy('submittedAt', 'desc')),
            (snap) => {
                // Live data always replaces the list — including an empty result,
                // so demo rows never linger once Firestore has answered.
                const docs: SupplierPriceEntry[] = snap.docs.map(doc => {
                    const d = doc.data();
                    return {
                        id: doc.id,
                        supplierName: d.supplierName || d.supplierId || 'Fournisseur',
                        category: (d.category || 'cement') as MaterialCategory,
                        productName: d.name || d.productName || d.itemName || d.category,
                        unitPrice: Number(d.unitPrice || 0),
                        unit: d.unit || 'unité',
                        region: (d.region || 'kinshasa').toLowerCase(),
                        currency: (d.currency === 'XOF' ? 'XOF' : 'CDF') as CurrencyCode,
                        submittedAt: typeof d.submittedAt === 'number' ? d.submittedAt : Date.now(),
                        status: KNOWN_STATUSES.includes(d.status) ? (d.status as PriceStatus) : 'pending',
                        isDemo: false,
                    };
                });
                setSubmissions(docs);
                setLoadError(false);
            },
            (err) => {
                console.error('supplier_prices listener failed:', err);
                setLoadError(true);
            }
        );

        const unsubBenchmarks = onSnapshot(
            collection(db, 'price_benchmarks'),
            (snap) => {
                if (!snap.empty) {
                    const next: Record<string, PriceBenchmark> = { ...DEFAULT_BENCHMARKS };
                    snap.docs.forEach(doc => {
                        const d = doc.data() as PriceBenchmark;
                        const key = `${d.materialCategory}_${(d.region || 'kinshasa').toLowerCase()}`;
                        next[key] = d;
                        if (!next[d.materialCategory]) {
                            next[d.materialCategory] = d;
                        }
                    });
                    setBenchmarks(next);
                }
            },
            () => {}
        );

        return () => {
            unsubPrices();
            unsubBenchmarks();
        };
    }, []);

    const showingDemo = submissions.some(s => s.isDemo);

    const processedSubmissions = submissions.map(sub => {
        const regionKey = `${sub.category}_${sub.region.toLowerCase()}`;
        const candidate = benchmarks[regionKey] || benchmarks[sub.category];
        // A benchmark in another currency (e.g. the Kinshasa CDF default for a
        // Cotonou XOF price) or with no usable average is not comparable.
        const benchmark = candidate
            && (!candidate.currency || candidate.currency === sub.currency)
            && Number(candidate.avgPrice) > 0
            ? candidate
            : null;
        const validation = benchmark ? validatePrice(sub.unitPrice, benchmark, { currency: sub.currency }) : null;
        return { ...sub, benchmark, validation };
    });

    type ProcessedSubmission = (typeof processedSubmissions)[number];
    const isFlagged = (s: ProcessedSubmission) =>
        (s.validation && !s.validation.isValid) || s.status === 'flagged' || s.status === 'flagged_low';

    const filtered = filter === 'all'
        ? processedSubmissions
        : filter === 'flagged'
            ? processedSubmissions.filter(isFlagged)
            : processedSubmissions.filter(s => s.status === 'approved');

    const handleAction = async (id: string, action: 'approved' | 'rejected') => {
        const target = submissions.find(s => s.id === id);
        // Demo rows do not exist server-side: nothing to approve or reject.
        if (!target || target.isDemo) return;

        setProcessingId(id);
        setErrorMessage(null);

        // Optimistically update local state, remembering the previous status for rollback
        const previousStatus = target.status;
        setSubmissions(prev => prev.map(s => s.id === id ? { ...s, status: action } : s));

        try {
            const approvePriceFn = httpsCallable(functions, 'approveSupplierPrice');
            // The function expects the resulting status ('approved' | 'rejected').
            await approvePriceFn({ priceId: id, action });
        } catch (err: any) {
            // Nothing changed server-side, so the listener won't correct us: roll back.
            setSubmissions(prev => prev.map(s => s.id === id ? { ...s, status: previousStatus } : s));
            setErrorMessage(err?.message || ta('price.actionError'));
        }
        setProcessingId(null);
    };

    return (
        <div className="space-y-4">
            {loadError && (
                <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-sm" role="alert">
                    {ta('price.loadError')}
                </div>
            )}

            {errorMessage && (
                <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-sm">
                    {errorMessage}
                </div>
            )}

            {showingDemo && (
                <div className="bg-construction-faint border border-construction-soft text-construction px-4 py-3 rounded-xl text-sm font-semibold">
                    {ta('price.demoBanner')}
                </div>
            )}

            {/* Filter bar */}
            <div className="flex gap-2">
                {(['all', 'flagged', 'approved'] as const).map(f => (
                    <button
                        key={f}
                        onClick={() => setFilter(f)}
                        className={`px-3 py-1.5 rounded-lg text-sm font-medium ${
                            filter === f ? 'bg-construction-soft text-construction' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                        }`}
                    >
                        {f === 'all' ? ta('const.filterAll') : f === 'flagged' ? ta('const.filterFlagged') : ta('const.filterApproved')}
                        {f === 'flagged' && (
                            <span className="ml-1.5 bg-red-500 text-white text-xs px-1.5 py-0.5 rounded-full">
                                {processedSubmissions.filter(isFlagged).length}
                            </span>
                        )}
                    </button>
                ))}
            </div>

            {/* Submissions list */}
            <div className="space-y-3">
                {submissions.length === 0 && !loadError && (
                    <p className="text-sm text-gray-500 text-center py-8">{ta('price.empty')}</p>
                )}

                {filtered.map(sub => {
                    const style = sub.validation
                        ? RECOMMENDATION_STYLES[sub.validation.recommendation]
                        : RECOMMENDATION_STYLES.review;

                    return (
                        <div key={sub.id} className={`${style.bg} rounded-xl p-4 border ${style.border}`}>
                            <div className="flex justify-between items-start mb-3">
                                <div>
                                    <h4 className="font-semibold text-gray-900">{sub.productName}</h4>
                                    <p className="text-sm text-gray-600">{sub.supplierName} • <span className="capitalize">{sub.region}</span></p>
                                </div>
                                <div className="flex flex-wrap items-center justify-end gap-2">
                                    {sub.isDemo && (
                                        <span className="px-3 py-1 rounded-full text-xs font-semibold uppercase bg-construction-soft text-construction">
                                            {ta('price.demoBadge')}
                                        </span>
                                    )}
                                    {sub.status === 'flagged_low' && (
                                        <span className="px-3 py-1 rounded-full text-xs font-semibold bg-red-100 text-red-700">
                                            {ta('price.flaggedLow')}
                                        </span>
                                    )}
                                    <span className={`px-3 py-1 rounded-full text-xs font-semibold ${style.text} ${style.bg}`}>
                                        {ta(style.labelKey)}
                                    </span>
                                </div>
                            </div>

                            <div className="grid grid-cols-4 gap-4 mb-3 text-sm">
                                <div>
                                    <p className="text-gray-500">{ta('const.submittedPrice')}</p>
                                    <p className="font-bold text-gray-900">{formatMoney(sub.unitPrice, sub.currency)}/{sub.unit}</p>
                                </div>
                                <div>
                                    <p className="text-gray-500">{ta('const.regionalAvg')}</p>
                                    <p className="font-medium text-gray-700">
                                        {sub.benchmark ? formatMoney(sub.benchmark.avgPrice, sub.benchmark.currency || sub.currency) : '—'}
                                    </p>
                                </div>
                                <div>
                                    <p className="text-gray-500">{ta('const.variance')}</p>
                                    {sub.validation ? (
                                        <p className={`font-bold ${
                                            Math.abs(sub.validation.variancePercent) > 30 ? 'text-red-600' :
                                            Math.abs(sub.validation.variancePercent) > 15 ? 'text-yellow-600' : 'text-green-600'
                                        }`}>
                                            {`${sub.validation.variancePercent > 0 ? '+' : ''}${sub.validation.variancePercent}%`}
                                        </p>
                                    ) : (
                                        <p className="text-xs font-medium text-gray-500">{ta('price.noBenchmark')}</p>
                                    )}
                                </div>
                                <div>
                                    <p className="text-gray-500">{ta('const.alerts')}</p>
                                    <p className="text-sm">
                                        {sub.validation?.flags.length ? sub.validation.flags.join(', ') : ta('const.none')}
                                    </p>
                                </div>
                            </div>

                            {isActionable(sub.status) && (
                                <div className="flex gap-2 justify-end">
                                    <button
                                        onClick={() => handleAction(sub.id, 'rejected')}
                                        disabled={sub.isDemo || processingId === sub.id}
                                        className="px-4 py-1.5 rounded-lg text-sm font-medium bg-white border border-red-300 text-red-600 hover:bg-red-50 disabled:opacity-50"
                                    >
                                        {ta('const.rejectBtn')}
                                    </button>
                                    <button
                                        onClick={() => handleAction(sub.id, 'approved')}
                                        disabled={sub.isDemo || processingId === sub.id}
                                        className="px-4 py-1.5 rounded-lg text-sm font-medium bg-primary text-white hover:bg-primary-dark disabled:opacity-50"
                                    >
                                        {ta('const.approveBtn')}
                                    </button>
                                </div>
                            )}

                            {sub.status === 'approved' && (
                                <p className="text-sm font-medium text-right text-primary">{ta('const.approvedStatus')}</p>
                            )}
                            {sub.status === 'rejected' && (
                                <p className="text-sm font-medium text-right text-danger">{ta('const.rejectedStatus')}</p>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
