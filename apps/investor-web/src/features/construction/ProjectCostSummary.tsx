"use client";
import React, { useState, useEffect } from 'react';
import { collection, onSnapshot } from 'firebase/firestore';
import type { Material, MaterialCategory, PriceBenchmark } from '@diaspora-trust/core-logic';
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

export function ProjectCostSummary() {
    const { ta } = useAppT();
    const [materials, setMaterials] = useState<Material[]>(DEFAULT_MATERIALS);
    const [benchmarks, setBenchmarks] = useState<Map<MaterialCategory, PriceBenchmark>>(DEFAULT_BENCHMARKS);

    useEffect(() => {
        const unsubMaterials = onSnapshot(
            collection(db, 'materials'),
            (snap) => {
                if (!snap.empty) {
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
                }
            },
            () => {}
        );

        const unsubBenchmarks = onSnapshot(
            collection(db, 'price_benchmarks'),
            (snap) => {
                if (!snap.empty) {
                    const map = new Map<MaterialCategory, PriceBenchmark>(DEFAULT_BENCHMARKS);
                    snap.docs.forEach(d => {
                        const bm = d.data() as PriceBenchmark;
                        if (bm.materialCategory && (bm.currency === 'CDF' || !map.has(bm.materialCategory))) {
                            map.set(bm.materialCategory, bm);
                        }
                    });
                    setBenchmarks(map);
                }
            },
            () => {}
        );

        return () => {
            unsubMaterials();
            unsubBenchmarks();
        };
    }, []);

    const costSummary = calculateProjectCostSummary(materials, benchmarks);
    const trackingSummary = summarizeProjectMaterials(materials);

    const varianceColor = costSummary.overallVariancePercent > 20
        ? 'text-danger' : costSummary.overallVariancePercent > 10
        ? 'text-construction-strong' : 'text-primary';

    return (
        <div className="space-y-6">
            {/* KPI Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-white rounded-xl p-5 border border-gray-100 shadow-sm">
                    <p className="text-sm text-gray-500 mb-1">{ta('const.totalSubmitted')}</p>
                    <p className="text-2xl font-bold text-gray-900">
                        {formatMoney(costSummary.totalSubmitted, 'CDF')}
                    </p>
                </div>
                <div className="bg-white rounded-xl p-5 border border-gray-100 shadow-sm">
                    <p className="text-sm text-gray-500 mb-1">{ta('const.regionalBenchmark')}</p>
                    <p className="text-2xl font-bold text-gray-900">
                        {formatMoney(costSummary.totalBenchmark, 'CDF')}
                    </p>
                </div>
                <div className="bg-white rounded-xl p-5 border border-gray-100 shadow-sm">
                    <p className="text-sm text-gray-500 mb-1">{ta('const.overallVariance')}</p>
                    <p className={`text-2xl font-bold ${varianceColor}`}>
                        {costSummary.overallVariancePercent > 0 ? '+' : ''}{costSummary.overallVariancePercent}%
                    </p>
                </div>
                <div className="bg-white rounded-xl p-5 border border-gray-100 shadow-sm">
                    <p className="text-sm text-gray-500 mb-1">{ta('const.savingsOpportunity')}</p>
                    <p className="text-2xl font-bold text-primary">
                        {formatMoney(costSummary.savingsOpportunity, 'CDF')}
                    </p>
                </div>
            </div>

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
            {costSummary.flaggedItems.length > 0 && (
                <div className="bg-red-50 rounded-xl p-6 border border-red-200">
                    <h3 className="font-semibold text-red-800 mb-3">
                        {ta('const.flaggedItems', { count: costSummary.flaggedItems.length })}
                    </h3>
                    <div className="space-y-2">
                        {costSummary.flaggedItems.map(item => {
                            const bm = benchmarks.get(item.category);
                            const variance = bm
                                ? ((item.unitPriceSubmitted - bm.avgPrice) / bm.avgPrice * 100).toFixed(1)
                                : '?';
                            return (
                                <div key={item.id} className="flex justify-between items-center bg-white rounded-lg p-3 border border-red-100">
                                    <div>
                                        <p className="font-medium text-gray-900">{item.name}</p>
                                        <p className="text-sm text-gray-500">{item.quantity} {item.unit}</p>
                                    </div>
                                    <div className="text-right">
                                        <p className="font-semibold text-danger">+{variance}%</p>
                                        <p className="text-xs text-gray-500">
                                            {formatMoney(item.unitPriceSubmitted, 'CDF')} vs {bm ? formatMoney(bm.avgPrice, 'CDF') : '?'}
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

