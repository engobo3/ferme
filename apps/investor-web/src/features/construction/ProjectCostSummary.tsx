"use client";
import React, { useState, useEffect } from 'react';
import { collection, onSnapshot } from 'firebase/firestore';
import type { CurrencyCode, Material, MaterialCategory, PriceBenchmark } from '@diaspora-trust/core-logic';
import { calculateProjectCostSummary, summarizeProjectMaterials, formatMoney } from '@diaspora-trust/core-logic';
import { db } from '../../lib/firebase';
import { useAppT } from '../../lib/i18n';
import { DEFAULT_MATERIALS } from './MaterialTracker';

const DEFAULT_BENCHMARKS = new Map<MaterialCategory, PriceBenchmark>([
    ['cement', { materialCategory: 'cement', region: 'kinshasa', avgPrice: 5500, minPrice: 4800, maxPrice: 6200, currency: 'CDF', lastUpdated: Date.now(), sampleSize: 15 }],
    ['blocks', { materialCategory: 'blocks', region: 'kinshasa', avgPrice: 300, minPrice: 250, maxPrice: 380, currency: 'CDF', lastUpdated: Date.now(), sampleSize: 12 }],
    ['rebar', { materialCategory: 'rebar', region: 'kinshasa', avgPrice: 7000, minPrice: 6000, maxPrice: 8000, currency: 'CDF', lastUpdated: Date.now(), sampleSize: 8 }],
    ['roofing', { materialCategory: 'roofing', region: 'kinshasa', avgPrice: 11000, minPrice: 9500, maxPrice: 12500, currency: 'CDF', lastUpdated: Date.now(), sampleSize: 6 }],
]);

function materialCurrency(m: Material): CurrencyCode {
    return m.currency === 'XOF' || m.currency === 'USD' ? m.currency : 'CDF';
}

/** Legacy benchmark docs may lack a currency: infer it from the region. */
function benchmarkCurrency(bm: PriceBenchmark): CurrencyCode {
    if (bm.currency === 'CDF' || bm.currency === 'XOF' || bm.currency === 'USD') return bm.currency;
    return (bm.region || '').toLowerCase() === 'cotonou' ? 'XOF' : 'CDF';
}

/**
 * Benchmarks usable for one currency. The built-in defaults are Kinshasa CDF
 * figures, so they only ever back CDF materials; live docs override them.
 * Benchmarks with no positive average are dropped (they would yield Infinity%).
 */
function benchmarksForCurrency(live: PriceBenchmark[], currency: CurrencyCode): Map<MaterialCategory, PriceBenchmark> {
    const map = new Map<MaterialCategory, PriceBenchmark>(currency === 'CDF' ? DEFAULT_BENCHMARKS : undefined);
    live.forEach(bm => {
        if (bm.materialCategory && benchmarkCurrency(bm) === currency && Number(bm.avgPrice) > 0) {
            map.set(bm.materialCategory, bm);
        }
    });
    return map;
}

export function ProjectCostSummary() {
    const { ta } = useAppT();
    const [materials, setMaterials] = useState<Material[]>(DEFAULT_MATERIALS);
    // True while `materials` holds the built-in preview fixtures, not Firestore data.
    const [isDemo, setIsDemo] = useState(true);
    const [liveBenchmarks, setLiveBenchmarks] = useState<PriceBenchmark[]>([]);
    const [loadError, setLoadError] = useState(false);

    useEffect(() => {
        const unsubMaterials = onSnapshot(
            collection(db, 'materials'),
            (snap) => {
                setLoadError(false);
                if (snap.empty) {
                    // No real materials (or the last one was removed): fall back
                    // to the preview fixtures, explicitly labelled as demo.
                    setMaterials(DEFAULT_MATERIALS);
                    setIsDemo(true);
                    return;
                }
                const list: Material[] = snap.docs.map(d => {
                    const data = d.data();
                    return {
                        id: d.id,
                        projectId: data.projectId || 'ferme-kikwit',
                        name: data.name || 'Matériau',
                        category: (data.category || 'cement') as MaterialCategory,
                        quantity: Number(data.quantity || 0),
                        unit: data.unit || 'unités',
                        unitPriceSubmitted: Number(data.unitPriceSubmitted || 0),
                        unitPriceBenchmark: data.unitPriceBenchmark ? Number(data.unitPriceBenchmark) : undefined,
                        currency: data.currency || 'CDF',
                        status: data.status || 'quoted',
                        trackingEvents: Array.isArray(data.trackingEvents) ? data.trackingEvents : [],
                    };
                });
                setMaterials(list);
                setIsDemo(false);
            },
            (err) => {
                console.error('materials listener failed:', err);
                setLoadError(true);
            }
        );

        const unsubBenchmarks = onSnapshot(
            collection(db, 'price_benchmarks'),
            (snap) => {
                setLiveBenchmarks(snap.docs.map(d => d.data() as PriceBenchmark));
            },
            (err) => {
                console.error('price_benchmarks listener failed:', err);
                setLoadError(true);
            }
        );

        return () => {
            unsubMaterials();
            unsubBenchmarks();
        };
    }, []);

    // Amounts in different currencies are never added together: one summary per currency.
    const currencies: CurrencyCode[] = [];
    materials.forEach(m => {
        const c = materialCurrency(m);
        if (!currencies.includes(c)) currencies.push(c);
    });
    if (currencies.length === 0) currencies.push('CDF');

    const groups = currencies.map(currency => {
        const benchmarks = benchmarksForCurrency(liveBenchmarks, currency);
        const summary = calculateProjectCostSummary(
            materials.filter(m => materialCurrency(m) === currency),
            benchmarks,
        );
        return { currency, benchmarks, summary };
    });

    const flaggedItems = groups.flatMap(g =>
        g.summary.flaggedItems.map(item => ({ item, currency: g.currency, bm: g.benchmarks.get(item.category) })),
    );

    const trackingSummary = summarizeProjectMaterials(materials);

    return (
        <div className="space-y-6">
            {loadError && (
                <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-sm" role="alert">
                    {ta('cost.loadError')}
                </div>
            )}
            {isDemo && (
                <div className="bg-construction-soft border border-construction text-construction px-4 py-3 rounded-xl text-sm font-semibold">
                    {ta('cost.demoBanner')}
                </div>
            )}

            {/* KPI Cards — one row per currency */}
            {groups.map(({ currency, summary }) => {
                const varianceColor = summary.overallVariancePercent > 20
                    ? 'text-danger' : summary.overallVariancePercent > 10
                    ? 'text-construction-strong' : 'text-primary';
                const hasBenchmark = summary.totalBenchmark > 0;

                return (
                    <div key={currency} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                        <div className="bg-white rounded-xl p-5 border border-gray-100 shadow-sm">
                            <p className="text-sm text-gray-500 mb-1">{ta('const.totalSubmitted')}</p>
                            <p className="text-2xl font-bold text-gray-900">
                                {formatMoney(summary.totalSubmitted, currency)}
                            </p>
                        </div>
                        <div className="bg-white rounded-xl p-5 border border-gray-100 shadow-sm">
                            <p className="text-sm text-gray-500 mb-1">{ta('const.regionalBenchmark')}</p>
                            <p className="text-2xl font-bold text-gray-900">
                                {hasBenchmark ? formatMoney(summary.totalBenchmark, currency) : '—'}
                            </p>
                            {!hasBenchmark && (
                                <p className="text-xs text-gray-500">{ta('cost.noBenchmark')}</p>
                            )}
                        </div>
                        <div className="bg-white rounded-xl p-5 border border-gray-100 shadow-sm">
                            <p className="text-sm text-gray-500 mb-1">{ta('const.overallVariance')}</p>
                            {hasBenchmark ? (
                                <p className={`text-2xl font-bold ${varianceColor}`}>
                                    {summary.overallVariancePercent > 0 ? '+' : ''}{summary.overallVariancePercent}%
                                </p>
                            ) : (
                                <p className="text-2xl font-bold text-gray-400">—</p>
                            )}
                        </div>
                        <div className="bg-white rounded-xl p-5 border border-gray-100 shadow-sm">
                            <p className="text-sm text-gray-500 mb-1">{ta('const.savingsOpportunity')}</p>
                            {hasBenchmark ? (
                                <p className="text-2xl font-bold text-primary">
                                    {formatMoney(summary.savingsOpportunity, currency)}
                                </p>
                            ) : (
                                <p className="text-2xl font-bold text-gray-400">—</p>
                            )}
                        </div>
                    </div>
                );
            })}

            {/* Material Progress */}
            <div className="bg-white rounded-xl p-6 border border-gray-100 shadow-sm">
                <h3 className="font-semibold text-gray-900 mb-4">{ta('const.materialProgress')}</h3>
                <div className="flex items-center gap-6 mb-4">
                    <div className="flex-1">
                        <div className="h-4 bg-gray-100 rounded-full overflow-hidden">
                            <div
                                className="h-full bg-primary-bright rounded-full transition-all"
                                style={{ width: `${trackingSummary.completionPercent}%` }}
                            />
                        </div>
                    </div>
                    <span className="text-lg font-bold text-gray-900">{trackingSummary.completionPercent}%</span>
                </div>
                <div className="grid grid-cols-4 gap-4 text-center">
                    <div>
                        <p className="text-2xl font-bold text-gray-900">{trackingSummary.total}</p>
                        <p className="text-xs text-gray-500">{ta('const.totalMaterials')}</p>
                    </div>
                    <div>
                        <p className="text-2xl font-bold text-primary">{trackingSummary.installed}</p>
                        <p className="text-xs text-gray-500">{ta('const.installedCount')}</p>
                    </div>
                    <div>
                        <p className="text-2xl font-bold text-info">{trackingSummary.inTransit}</p>
                        <p className="text-xs text-gray-500">{ta('const.inTransitCount')}</p>
                    </div>
                    <div>
                        <p className="text-2xl font-bold text-danger">{trackingSummary.missing}</p>
                        <p className="text-xs text-gray-500">{ta('const.missingCount')}</p>
                    </div>
                </div>
            </div>

            {/* Flagged Items */}
            {flaggedItems.length > 0 && (
                <div className="bg-red-50 rounded-xl p-6 border border-red-200">
                    <h3 className="font-semibold text-red-800 mb-3">
                        {ta('const.flaggedItems', { count: flaggedItems.length })}
                    </h3>
                    <div className="space-y-2">
                        {flaggedItems.map(({ item, currency, bm }) => {
                            // No usable benchmark average → no percentage (never Infinity%/NaN%).
                            const variance = bm && bm.avgPrice > 0
                                ? (item.unitPriceSubmitted - bm.avgPrice) / bm.avgPrice * 100
                                : null;
                            const varianceLabel = variance !== null && Number.isFinite(variance)
                                ? `${variance > 0 ? '+' : ''}${variance.toFixed(1)}%`
                                : '—';
                            return (
                                <div key={item.id} className="flex justify-between items-center bg-white rounded-lg p-3 border border-red-100">
                                    <div>
                                        <p className="font-medium text-gray-900">{item.name}</p>
                                        <p className="text-sm text-gray-500">{item.quantity} {item.unit}</p>
                                    </div>
                                    <div className="text-right">
                                        <p className="font-semibold text-danger">{varianceLabel}</p>
                                        <p className="text-xs text-gray-500">
                                            {formatMoney(item.unitPriceSubmitted, currency)} vs {bm ? formatMoney(bm.avgPrice, currency) : '—'}
                                        </p>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}
        </div>
    );
}
