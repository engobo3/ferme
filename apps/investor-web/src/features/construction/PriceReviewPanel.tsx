"use client";
import React, { useState, useEffect } from 'react';
import { collection, onSnapshot, query, orderBy } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { validatePrice, formatMoney } from '@diaspora-trust/core-logic';
import type { PriceBenchmark, MaterialCategory, CurrencyCode } from '@diaspora-trust/core-logic';
import { db, functions } from '../../lib/firebase';
import { useAppT } from '../../lib/i18n';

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
    status: 'pending' | 'approved' | 'flagged' | 'rejected';
}

const DEFAULT_SUBMISSIONS: SupplierPriceEntry[] = [
    { id: 'sp1', supplierName: 'Dépôt Kinshasa Central', category: 'cement', productName: 'Ciment Dangote 50kg', unitPrice: 5800, unit: 'sac', region: 'kinshasa', currency: 'CDF', submittedAt: Date.now() - 3600000, status: 'pending' },
    { id: 'sp2', supplierName: 'Dépôt Kinshasa Central', category: 'blocks', productName: 'Parpaings 15x20x40', unitPrice: 320, unit: 'pièce', region: 'kinshasa', currency: 'CDF', submittedAt: Date.now() - 7200000, status: 'pending' },
    { id: 'sp3', supplierName: 'Quincaillerie Maputo', category: 'rebar', productName: 'Fer à béton 12 mm', unitPrice: 12000, unit: 'barre', region: 'kinshasa', currency: 'CDF', submittedAt: Date.now() - 10800000, status: 'pending' },
    { id: 'sp4', supplierName: 'Ets Bukavu Matériaux', category: 'cement', productName: 'Ciment CimGabon 50kg', unitPrice: 3200, unit: 'sac', region: 'kinshasa', currency: 'CDF', submittedAt: Date.now() - 14400000, status: 'pending' },
    { id: 'sp5', supplierName: 'Fournisseur Express', category: 'roofing', productName: 'Tôle bac 3 m', unitPrice: 11500, unit: 'feuille', region: 'kinshasa', currency: 'CDF', submittedAt: Date.now() - 18000000, status: 'pending' },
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

export function PriceReviewPanel() {
    const { ta } = useAppT();
    const [submissions, setSubmissions] = useState<SupplierPriceEntry[]>(DEFAULT_SUBMISSIONS);
    const [benchmarks, setBenchmarks] = useState<Record<string, PriceBenchmark>>(DEFAULT_BENCHMARKS);
    const [filter, setFilter] = useState<'all' | 'flagged' | 'approved'>('all');
    const [processingId, setProcessingId] = useState<string | null>(null);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);

    useEffect(() => {
        const unsubPrices = onSnapshot(
            query(collection(db, 'supplier_prices'), orderBy('submittedAt', 'desc')),
            (snap) => {
                if (!snap.empty) {
                    const docs: SupplierPriceEntry[] = snap.docs.map(doc => {
                        const d = doc.data();
                        return {
                            id: doc.id,
                            supplierName: d.supplierName || d.supplierId || 'Fournisseur',
                            category: (d.category || 'cement') as MaterialCategory,
                            productName: d.productName || d.category,
                            unitPrice: Number(d.unitPrice || 0),
                            unit: d.unit || 'unité',
                            region: (d.region || 'kinshasa').toLowerCase(),
                            currency: (d.currency === 'XOF' ? 'XOF' : 'CDF') as CurrencyCode,
                            submittedAt: typeof d.submittedAt === 'number' ? d.submittedAt : Date.now(),
                            status: d.status || 'pending',
                        };
                    });
                    setSubmissions(docs);
                }
            },
            () => {
                // Keep default submissions on permission/offline fallback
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

    const processedSubmissions = submissions.map(sub => {
        const regionKey = `${sub.category}_${sub.region.toLowerCase()}`;
        const benchmark = benchmarks[regionKey] || benchmarks[sub.category];
        const validation = benchmark ? validatePrice(sub.unitPrice, benchmark, { currency: sub.currency }) : null;
        return { ...sub, benchmark, validation };
    });

    const filtered = filter === 'all'
        ? processedSubmissions
        : filter === 'flagged'
            ? processedSubmissions.filter(s => (s.validation && !s.validation.isValid) || s.status === 'flagged')
            : processedSubmissions.filter(s => s.status === 'approved');

    const handleAction = async (id: string, action: 'approved' | 'rejected') => {
        setProcessingId(id);
        setErrorMessage(null);

        // Optimistically update local state, remembering the previous status for rollback
        const previousStatus = submissions.find(s => s.id === id)?.status;
        setSubmissions(prev => prev.map(s => s.id === id ? { ...s, status: action } : s));

        // If this is a real Firestore document (not sp1..sp5 demo fallback), invoke the Cloud Function
        if (!id.startsWith('sp')) {
            try {
                const approvePriceFn = httpsCallable(functions, 'approveSupplierPrice');
                // The function expects the resulting status ('approved' | 'rejected').
                await approvePriceFn({ priceId: id, action });
            } catch (err: any) {
                // Nothing changed server-side, so the listener won't correct us: roll back.
                if (previousStatus) {
                    setSubmissions(prev => prev.map(s => s.id === id ? { ...s, status: previousStatus } : s));
                }
                setErrorMessage(err?.message || 'Erreur lors de la validation du prix.');
            }
        }
        setProcessingId(null);
    };

    return (
        <div className="space-y-4">
            {errorMessage && (
                <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-sm">
                    {errorMessage}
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
                                {processedSubmissions.filter(s => (s.validation && !s.validation.isValid) || s.status === 'flagged').length}
                            </span>
                        )}
                    </button>
                ))}
            </div>

            {/* Submissions list */}
            <div className="space-y-3">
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
                                <span className={`px-3 py-1 rounded-full text-xs font-semibold ${style.text} ${style.bg}`}>
                                    {ta(style.labelKey)}
                                </span>
                            </div>

                            <div className="grid grid-cols-4 gap-4 mb-3 text-sm">
                                <div>
                                    <p className="text-gray-500">{ta('const.submittedPrice')}</p>
                                    <p className="font-bold text-gray-900">{formatMoney(sub.unitPrice, sub.currency)}/{sub.unit}</p>
                                </div>
                                <div>
                                    <p className="text-gray-500">{ta('const.regionalAvg')}</p>
                                    <p className="font-medium text-gray-700">
                                        {sub.benchmark ? formatMoney(sub.benchmark.avgPrice, sub.benchmark.currency || sub.currency) : '?'}
                                    </p>
                                </div>
                                <div>
                                    <p className="text-gray-500">{ta('const.variance')}</p>
                                    <p className={`font-bold ${
                                        sub.validation && Math.abs(sub.validation.variancePercent) > 30 ? 'text-red-600' :
                                        sub.validation && Math.abs(sub.validation.variancePercent) > 15 ? 'text-yellow-600' : 'text-green-600'
                                    }`}>
                                        {sub.validation ? `${sub.validation.variancePercent > 0 ? '+' : ''}${sub.validation.variancePercent}%` : '-'}
                                    </p>
                                </div>
                                <div>
                                    <p className="text-gray-500">{ta('const.alerts')}</p>
                                    <p className="text-sm">
                                        {sub.validation?.flags.length ? sub.validation.flags.join(', ') : ta('const.none')}
                                    </p>
                                </div>
                            </div>

                            {(sub.status === 'pending' || sub.status === 'flagged') && (
                                <div className="flex gap-2 justify-end">
                                    <button
                                        onClick={() => handleAction(sub.id, 'rejected')}
                                        disabled={processingId === sub.id}
                                        className="px-4 py-1.5 rounded-lg text-sm font-medium bg-white border border-red-300 text-red-600 hover:bg-red-50 disabled:opacity-50"
                                    >
                                        {ta('const.rejectBtn')}
                                    </button>
                                    <button
                                        onClick={() => handleAction(sub.id, 'approved')}
                                        disabled={processingId === sub.id}
                                        className="px-4 py-1.5 rounded-lg text-sm font-medium bg-primary text-white hover:bg-primary-dark disabled:opacity-50"
                                    >
                                        {ta('const.approveBtn')}
                                    </button>
                                </div>
                            )}

                            {sub.status !== 'pending' && sub.status !== 'flagged' && (
                                <p className={`text-sm font-medium text-right ${
                                    sub.status === 'approved' ? 'text-primary' : 'text-danger'
                                }`}>
                                    {sub.status === 'approved' ? ta('const.approvedStatus') : ta('const.rejectedStatus')}
                                </p>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

