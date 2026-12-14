"use client";
import React, { useState } from 'react';
import { PriceReviewPanel } from './PriceReviewPanel';
import { MaterialTracker } from './MaterialTracker';
import { ProjectCostSummary } from './ProjectCostSummary';
import { useAppT } from '../../lib/i18n';

type ConstructionTab = 'overview' | 'prices' | 'materials';

export default function ConstructionDashboard() {
    const { ta } = useAppT();
    const [activeTab, setActiveTab] = useState<ConstructionTab>('overview');

    return (
        <div className="space-y-6">
            {/* Tab Navigation */}
            <div className="flex gap-2 border-b border-gray-200 pb-2" role="tablist">
                {([
                    { key: 'overview', label: ta('const.overviewTab') },
                    { key: 'prices', label: ta('const.pricesTab') },
                    { key: 'materials', label: ta('const.materialsTab') },
                ] as const).map(tab => (
                    <button
                        key={tab.key}
                        role="tab"
                        aria-selected={activeTab === tab.key}
                        onClick={() => setActiveTab(tab.key)}
                        className={`px-4 py-2 rounded-t-lg text-sm font-medium transition-colors ${
                            activeTab === tab.key
                                ? 'bg-construction-soft text-construction border-b-2 border-construction'
                                : 'text-gray-500 hover:text-gray-700 hover:bg-gray-50'
                        }`}
                    >
                        {tab.label}
                    </button>
                ))}
            </div>

            {/* Tab Content */}
            {activeTab === 'overview' && <ProjectCostSummary />}
            {activeTab === 'prices' && <PriceReviewPanel />}
            {activeTab === 'materials' && <MaterialTracker />}
        </div>
    );
}

