"use client";
import React, { useState, useEffect } from 'react';
import { collection, onSnapshot, addDoc } from 'firebase/firestore';
import type { Material, MaterialCategory } from '@diaspora-trust/core-logic';
import { validateMaterialChainOfCustody, formatMoney } from '@diaspora-trust/core-logic';
import { useI18n } from '@diaspora-trust/shared-ui';
import { db } from '../../lib/firebase';
import { useAppT } from '../../lib/i18n';
import { useFarms } from '../../lib/useFarms';

export const DEFAULT_MATERIALS: Material[] = [
    {
        id: 'm1', projectId: 'demo', name: 'Ciment CimGabon 50kg', category: 'cement',
        quantity: 100, unit: 'sacs', unitPriceSubmitted: 6500, unitPriceBenchmark: 5500,
        status: 'delivered', trackingEvents: [
            { date: Date.now() - 5 * 86400000, event: 'purchased', verifiedBy: 'Fournisseur Central', photoUrl: undefined, gpsLocation: { latitude: -4.325, longitude: 15.322 } },
            { date: Date.now() - 3 * 86400000, event: 'in-transit', verifiedBy: 'Chauffeur Mbuyi', gpsLocation: { latitude: -4.330, longitude: 15.340 } },
            { date: Date.now() - 1 * 86400000, event: 'delivered-site', verifiedBy: 'Michel (opérateur)', gpsLocation: { latitude: -4.341, longitude: 15.355 } },
        ],
    },
    {
        id: 'm2', projectId: 'demo', name: 'Parpaings 15x20x40', category: 'blocks',
        quantity: 2000, unit: 'pièces', unitPriceSubmitted: 350, unitPriceBenchmark: 300,
        status: 'installed', trackingEvents: [
            { date: Date.now() - 10 * 86400000, event: 'purchased', verifiedBy: 'Briqueterie Nsele' },
            { date: Date.now() - 8 * 86400000, event: 'in-transit', verifiedBy: 'Chauffeur Kabongo' },
            { date: Date.now() - 7 * 86400000, event: 'delivered-site', verifiedBy: 'Michel (opérateur)' },
            { date: Date.now() - 2 * 86400000, event: 'installed', verifiedBy: 'Michel (opérateur)' },
        ],
    },
    {
        id: 'm3', projectId: 'demo', name: 'Fer à béton 12 mm', category: 'rebar',
        quantity: 50, unit: 'barres', unitPriceSubmitted: 8500, unitPriceBenchmark: 7000,
        status: 'purchased', trackingEvents: [
            { date: Date.now() - 1 * 86400000, event: 'purchased', verifiedBy: 'Quincaillerie Maputo' },
        ],
    },
    {
        id: 'm4', projectId: 'demo', name: 'Tôle bac alu 3 m', category: 'roofing',
        quantity: 40, unit: 'feuilles', unitPriceSubmitted: 12000,
        status: 'quoted', trackingEvents: [],
    },
];

const STATUS_LABELS: Record<string, { label: string; color: string }> = {
    'quoted': { label: 'Devis', color: 'bg-gray-100 text-gray-600' },
    'approved': { label: 'Approuvé', color: 'bg-info-soft text-info' },
    'purchased': { label: 'Acheté', color: 'bg-construction-soft text-construction' },
    'delivered': { label: 'Livré', color: 'bg-purple-100 text-purple-700' },
    'installed': { label: 'Installé', color: 'bg-primary-soft text-primary' },
    'damaged': { label: 'Endommagé', color: 'bg-red-100 text-red-700' },
    'missing': { label: 'Manquant', color: 'bg-red-100 text-red-700' },
    'theft_risk': { label: 'Risque de vol', color: 'bg-red-200 text-red-800' },
};

const EVENT_LABELS: Record<string, string> = {
    'purchased': 'Achat',
    'in-transit': 'En transit',
    'delivered-site': 'Livré sur site',
    'installed': 'Installé',
    'damaged': 'Endommagé',
    'missing': 'Manquant',
};

export function MaterialTracker() {
    const { t, locale } = useI18n();
    const { ta } = useAppT();
    const [materials, setMaterials] = useState<Material[]>(DEFAULT_MATERIALS);
    // True while `materials` holds the built-in preview fixtures, not Firestore data.
    const [isDemo, setIsDemo] = useState(true);
    const [loadError, setLoadError] = useState(false);
    const [expandedId, setExpandedId] = useState<string | null>(null);
    const [showAddForm, setShowAddForm] = useState(false);
    const [name, setName] = useState('');
    const [category, setCategory] = useState<MaterialCategory>('cement');
    const [quantity, setQuantity] = useState('');
    const [unit, setUnit] = useState('sacs');
    const [unitPrice, setUnitPrice] = useState('');
    const [saving, setSaving] = useState(false);
    const { farms } = useFarms();
    const [farmId, setFarmId] = useState('');
    const selectedFarm = farms.find(f => f.id === farmId) ?? farms[0];

    useEffect(() => {
        const unsub = onSnapshot(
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
                        projectId: data.projectId || '',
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
        return () => unsub();
    }, []);

    const handleAddMaterial = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!name.trim() || !quantity || !unitPrice || !selectedFarm) return;
        setSaving(true);
        try {
            await addDoc(collection(db, 'materials'), {
                projectId: selectedFarm.id,
                name: name.trim(),
                category,
                quantity: Number(quantity),
                unit: unit.trim() || 'sacs',
                unitPriceSubmitted: Number(unitPrice),
                currency: selectedFarm.region === 'cotonou' ? 'XOF' : 'CDF',
                status: 'quoted',
                trackingEvents: [],
                createdAt: Date.now(),
            });
            setName('');
            setQuantity('');
            setUnitPrice('');
            setShowAddForm(false);
        } catch (err) {
            console.error('Failed to add material:', err);
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="space-y-4">
            {loadError && (
                <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-sm" role="alert">
                    {ta('mat.loadError')}
                </div>
            )}
            {isDemo && (
                <div className="bg-construction-soft border border-construction text-construction px-4 py-3 rounded-xl text-sm font-semibold">
                    {ta('mat.demoBanner')}
                </div>
            )}

            {/* Top Bar: Legend + Add Button */}
            <div className="flex justify-between items-center flex-wrap gap-3">
                <div className="flex gap-2 flex-wrap">
                    {Object.entries(STATUS_LABELS).map(([key, val]) => (
                        <span key={key} className={`px-2.5 py-1 rounded-full text-xs font-medium ${val.color}`}>
                            {val.label}
                        </span>
                    ))}
                </div>
                <button
                    onClick={() => setShowAddForm(!showAddForm)}
                    className="px-4 py-2 rounded-lg text-sm font-semibold bg-construction text-white hover:bg-construction-strong transition-colors"
                >
                    {showAddForm ? t('common.cancel') : ta('const.addMaterialBtn')}
                </button>
            </div>

            {/* Add Material Form */}
            {showAddForm && (
                <form onSubmit={handleAddMaterial} className="bg-white rounded-xl p-4 border border-construction-soft shadow-sm grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
                    <div className="md:col-span-5">
                        <label className="block text-xs font-medium text-gray-600 mb-1">{ta('appr.taskFarmLabel')}</label>
                        <select
                            value={selectedFarm?.id ?? ''}
                            onChange={e => setFarmId(e.target.value)}
                            disabled={farms.length === 0}
                            className="w-full max-w-xs px-3 py-2 border border-gray-300 rounded-lg text-sm"
                        >
                            {farms.length === 0 && <option value="">{ta('appr.noFarmOption')}</option>}
                            {farms.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
                        </select>
                    </div>
                    <div className="md:col-span-2">
                        <label className="block text-xs font-medium text-gray-600 mb-1">{ta('const.materialNameLabel')}</label>
                        <input
                            type="text"
                            value={name}
                            onChange={e => setName(e.target.value)}
                            required
                            placeholder="ex: Ciment Dangote 50kg"
                            className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                        />
                    </div>
                    <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1">{ta('appr.voucherCategory')}</label>
                        <select
                            value={category}
                            onChange={e => setCategory(e.target.value as MaterialCategory)}
                            className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                        >
                            <option value="cement">Ciment</option>
                            <option value="blocks">Parpaings</option>
                            <option value="rebar">Fer à béton</option>
                            <option value="roofing">Toiture</option>
                            <option value="sand">Sable</option>
                            <option value="gravel">Gravier</option>
                            <option value="timber">Bois</option>
                        </select>
                    </div>
                    <div className="flex gap-2">
                        <div className="flex-1">
                            <label className="block text-xs font-medium text-gray-600 mb-1">{ta('const.quantityLabel')}</label>
                            <input
                                type="number"
                                min="1"
                                value={quantity}
                                onChange={e => setQuantity(e.target.value)}
                                required
                                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                            />
                        </div>
                        <div className="w-24">
                            <label className="block text-xs font-medium text-gray-600 mb-1">{ta('const.unitLabel')}</label>
                            <input
                                type="text"
                                value={unit}
                                onChange={e => setUnit(e.target.value)}
                                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                            />
                        </div>
                    </div>
                    <div className="flex gap-2 items-end">
                        <div className="flex-1">
                            <label className="block text-xs font-medium text-gray-600 mb-1">{ta('const.unitPriceLabel')}</label>
                            <input
                                type="number"
                                min="1"
                                value={unitPrice}
                                onChange={e => setUnitPrice(e.target.value)}
                                required
                                className="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm"
                            />
                        </div>
                        <button
                            type="submit"
                            disabled={saving}
                            className="px-4 py-2 bg-primary text-white rounded-lg text-sm font-semibold hover:bg-primary-dark disabled:opacity-50"
                        >
                            {ta('const.saveMaterialBtn')}
                        </button>
                    </div>
                </form>
            )}

            {/* Material Cards */}
            {materials.map(material => {
                const custody = validateMaterialChainOfCustody(material);
                const statusStyle = STATUS_LABELS[material.status] || STATUS_LABELS['quoted'];
                const isExpanded = expandedId === material.id;

                return (
                    <div key={material.id} className="bg-white rounded-xl border border-gray-100 shadow-sm overflow-hidden">
                        {/* Header */}
                        <button
                            onClick={() => setExpandedId(isExpanded ? null : material.id)}
                            className="w-full flex justify-between items-center p-4 hover:bg-gray-50 transition-colors"
                        >
                            <div className="text-left">
                                <h4 className="font-semibold text-gray-900">{material.name}</h4>
                                <p className="text-sm text-gray-500">
                                    {material.quantity} {material.unit} • {formatMoney(material.unitPriceSubmitted, material.currency || 'CDF')}/{material.unit}
                                </p>
                            </div>
                            <div className="flex items-center gap-3">
                                {!custody.complete && custody.missingSteps.length > 0 && (
                                    <span className="text-xs bg-red-100 text-red-700 px-2 py-1 rounded-full font-medium">
                                        {custody.missingSteps.filter(s => s.startsWith('ALERT')).length > 0
                                            ? 'ALERTE'
                                            : ta('const.missingStepsCount', { count: custody.missingSteps.length })
                                        }
                                    </span>
                                )}
                                {custody.complete && (
                                    <span className="text-xs bg-primary-soft text-primary px-2 py-1 rounded-full font-medium">
                                        {ta('const.completeChain')}
                                    </span>
                                )}
                                <span className={`px-2.5 py-1 rounded-full text-xs font-medium ${statusStyle.color}`}>
                                    {statusStyle.label}
                                </span>
                                <svg
                                    className={`w-4 h-4 text-gray-400 transition-transform ${isExpanded ? 'rotate-180' : ''}`}
                                    fill="none" viewBox="0 0 24 24" stroke="currentColor"
                                >
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                                </svg>
                            </div>
                        </button>

                        {/* Expanded: Timeline */}
                        {isExpanded && (
                            <div className="px-4 pb-4 border-t border-gray-100 pt-3">
                                {material.trackingEvents.length === 0 ? (
                                    <p className="text-sm text-gray-400 italic">{ta('const.noEvents')}</p>
                                ) : (
                                    <div className="relative pl-6">
                                        {/* Vertical line */}
                                        <div className="absolute left-2 top-1 bottom-1 w-0.5 bg-gray-200" />

                                        {material.trackingEvents.map((event, i) => {
                                            const isLast = i === material.trackingEvents.length - 1;
                                            const isAlert = event.event === 'missing' || event.event === 'damaged';
                                            return (
                                                <div key={i} className="relative mb-4 last:mb-0">
                                                    {/* Dot */}
                                                    <div className={`absolute -left-4 top-1.5 w-3 h-3 rounded-full border-2 ${
                                                        isAlert ? 'bg-red-500 border-red-300' :
                                                        isLast ? 'bg-blue-500 border-blue-300' : 'bg-green-500 border-green-300'
                                                    }`} />

                                                    <div>
                                                        <div className="flex justify-between items-start">
                                                            <p className={`font-medium text-sm ${isAlert ? 'text-red-700' : 'text-gray-900'}`}>
                                                                {EVENT_LABELS[event.event] || event.event}
                                                            </p>
                                                            <p className="text-xs text-gray-400">
                                                                {new Date(event.date).toLocaleDateString(locale === 'fr' ? 'fr-FR' : 'en-US', { day: 'numeric', month: 'short' })}
                                                            </p>
                                                        </div>
                                                        <p className="text-xs text-gray-500">{ta('const.verifiedBy', { name: event.verifiedBy })}</p>
                                                        {event.gpsLocation && (
                                                            <p className="text-xs text-gray-400">
                                                                GPS: {event.gpsLocation.latitude.toFixed(3)}, {event.gpsLocation.longitude.toFixed(3)}
                                                            </p>
                                                        )}
                                                        {event.notes && (
                                                            <p className="text-xs text-gray-500 mt-1 italic">{event.notes}</p>
                                                        )}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}

                                {/* Missing steps warning */}
                                {custody.missingSteps.length > 0 && (
                                    <div className="mt-3 bg-red-50 rounded-lg p-3 border border-red-100">
                                        <p className="text-xs font-semibold text-red-700 mb-1">{ta('const.missingStepsTitle')}</p>
                                        {custody.missingSteps.map((step, i) => (
                                            <p key={i} className="text-xs text-red-600">- {EVENT_LABELS[step] || step}</p>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                );
            })}
        </div>
    );
}

