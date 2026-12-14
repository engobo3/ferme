import React, { useEffect, useState } from 'react';
import { formatMoney } from '@diaspora-trust/core-logic';
import type { CurrencyCode, MaterialCategory, RegionId, SupplierPriceSubmission } from '@diaspora-trust/core-logic';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { auth, db, functions } from '../../lib/firebase';
import { useRegion } from '../../lib/region';

const CATEGORIES: { value: MaterialCategory; label: string }[] = [
    { value: 'cement', label: 'Ciment (sac 50 kg)' },
    { value: 'blocks', label: 'Parpaings' },
    { value: 'sand', label: 'Sable (m³)' },
    { value: 'gravel', label: 'Gravier (m³)' },
    { value: 'rebar', label: 'Fer à béton' },
    { value: 'roofing', label: 'Tôle (pièce)' },
    { value: 'timber', label: 'Bois' },
    { value: 'plumbing', label: 'Plomberie' },
    { value: 'electrical', label: 'Électricité' },
    { value: 'paint', label: 'Peinture' },
    { value: 'other', label: 'Autre' },
];

/** Exemple de produit local par marché — évite les marques d'un autre pays. */
const NAME_EXAMPLES: Record<RegionId, string> = {
    kinshasa: 'Ex : Ciment CILU 42,5',
    cotonou: 'Ex : Ciment NOCIBÉ CPJ 35',
};

interface PriceEntry {
    category: MaterialCategory;
    name: string;
    unitPrice: number;
    unit: string;
}

interface SubmitPriceResult {
    success: boolean;
    message: string;
    results: { name: string; status: string; variancePercent?: number; strikesRemaining?: number }[];
    warnings: string[];
}

const SUBMISSION_STATUS_LABELS: Record<string, { label: string; style: string }> = {
    recorded: { label: 'Enregistré', style: 'bg-surface-muted text-slate-700' },
    approved: { label: 'Approuvé', style: 'bg-success-soft text-success' },
    flagged: { label: 'Signalé (>30 %)', style: 'bg-danger-soft text-danger' },
    flagged_low: { label: 'Bas (< -20 %)', style: 'bg-warning-soft text-warning' },
    rejected: { label: 'Rejeté', style: 'bg-danger-soft text-danger' },
};

export function PriceSubmission() {
    const { region } = useRegion();
    const [entries, setEntries] = useState<PriceEntry[]>([]);
    const [category, setCategory] = useState<MaterialCategory>('cement');
    const [name, setName] = useState('');
    const [price, setPrice] = useState('');
    const [unit, setUnit] = useState('sac');
    const [submitting, setSubmitting] = useState(false);
    const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
    const [warnings, setWarnings] = useState<string[]>([]);
    const [history, setHistory] = useState<SupplierPriceSubmission[]>([]);

    useEffect(() => {
        const uid = auth.currentUser?.uid;
        if (!uid) return;

        const q = query(collection(db, 'supplier_prices'), where('supplierId', '==', uid));
        const unsub = onSnapshot(
            q,
            (snap) => {
                const items: SupplierPriceSubmission[] = snap.docs.map(d => {
                    const data = d.data();
                    const rawTs = data.submittedAt;
                    const submittedAt = typeof rawTs === 'number' ? rawTs : rawTs?.toMillis?.() ?? Date.now();
                    return {
                        id: d.id,
                        supplierId: data.supplierId,
                        supplierName: data.supplierName,
                        category: data.category,
                        name: data.name,
                        unitPrice: Number(data.unitPrice) || 0,
                        unit: data.unit || 'unité',
                        region: data.region || region.id,
                        currency: data.currency || region.currency,
                        variancePercent: data.variancePercent ?? undefined,
                        status: data.status || 'recorded',
                        submittedAt,
                    };
                });
                items.sort((a, b) => b.submittedAt - a.submittedAt);
                setHistory(items);
            },
            (err) => {
                console.warn('Unable to load supplier price history:', err);
            }
        );
        return () => unsub();
    }, [region.id, region.currency]);

    const addEntry = () => {
        const parsed = parseFloat(price);
        if (!name.trim() || isNaN(parsed) || parsed <= 0) return;

        setEntries(prev => [...prev, { category, name: name.trim(), unitPrice: parsed, unit }]);
        setName('');
        setPrice('');
        setFeedback(null);
    };

    const removeEntry = (index: number) => {
        setEntries(prev => prev.filter((_, i) => i !== index));
    };

    const submitPrices = async () => {
        setSubmitting(true);
        setFeedback(null);
        setWarnings([]);
        try {
            const submitFn = httpsCallable<
                { entries: (PriceEntry & { currency: string })[]; region: RegionId; currency: string },
                SubmitPriceResult
            >(functions, 'submitSupplierPrice');

            const result = await submitFn({
                entries: entries.map(e => ({ ...e, currency: region.currency })),
                region: region.id,
                currency: region.currency,
            });

            const flagged = result.data.results.filter(r => r.status === 'flagged');
            setFeedback({
                kind: 'success',
                text: `${entries.length} prix soumis pour vérification (${region.city}, ${region.currency}).`,
            });
            setWarnings([
                ...result.data.warnings,
                ...flagged.map(f => `« ${f.name} » dépasse le prix de référence — signalé pour contrôle.`),
            ]);
            setEntries([]);
        } catch (error: unknown) {
            console.error('Price submission failed:', error);
            const message = error instanceof Error ? error.message : null;
            setFeedback({
                kind: 'error',
                text: message ? `Erreur : ${message}` : 'Échec de la soumission. Vérifiez votre connexion et réessayez.',
            });
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div className="space-y-6">
            <div className="bg-surface rounded-xl p-6 shadow-sm border border-line">
                <div className="flex items-center justify-between mb-4">
                    <h2 className="text-lg font-semibold text-slate-900">Soumettre vos prix</h2>
                    <span className="px-3 py-1 rounded-full text-xs font-semibold bg-chantier-100 text-chantier-700">
                        {region.city} · {region.currency}
                    </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
                    <div>
                        <label htmlFor="price-category" className="block text-sm font-medium text-slate-700 mb-1">
                            Catégorie
                        </label>
                        <select
                            id="price-category"
                            value={category}
                            onChange={e => setCategory(e.target.value as MaterialCategory)}
                            className="w-full min-h-11 border border-slate-300 rounded-lg px-3 py-2 bg-surface focus:outline-none focus:ring-2 focus:ring-brand-600"
                        >
                            {CATEGORIES.map(c => (
                                <option key={c.value} value={c.value}>{c.label}</option>
                            ))}
                        </select>
                    </div>
                    <div>
                        <label htmlFor="price-name" className="block text-sm font-medium text-slate-700 mb-1">
                            Nom du produit
                        </label>
                        <input
                            id="price-name"
                            value={name}
                            onChange={e => setName(e.target.value)}
                            placeholder={NAME_EXAMPLES[region.id]}
                            className="w-full min-h-11 border border-slate-300 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-brand-600"
                        />
                    </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
                    <div>
                        <label htmlFor="price-amount" className="block text-sm font-medium text-slate-700 mb-1">
                            Prix unitaire ({region.currency})
                        </label>
                        <input
                            id="price-amount"
                            type="number"
                            inputMode="numeric"
                            min="0"
                            value={price}
                            onChange={e => setPrice(e.target.value)}
                            placeholder={region.currency === 'CDF' ? '25 000' : '5 000'}
                            className="w-full min-h-11 border border-slate-300 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-brand-600"
                        />
                    </div>
                    <div>
                        <label htmlFor="price-unit" className="block text-sm font-medium text-slate-700 mb-1">
                            Unité
                        </label>
                        <input
                            id="price-unit"
                            value={unit}
                            onChange={e => setUnit(e.target.value)}
                            placeholder="sac, pièce, m³…"
                            className="w-full min-h-11 border border-slate-300 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-brand-600"
                        />
                    </div>
                </div>

                <button
                    onClick={addEntry}
                    className="w-full min-h-12 border-2 border-dashed border-slate-300 py-3 rounded-lg text-slate-600 hover:border-brand-600 hover:text-brand-700 transition-colors"
                >
                    + Ajouter ce produit
                </button>
            </div>

            {feedback && (
                <div
                    role="status"
                    className={`rounded-xl px-4 py-3 text-sm font-medium border ${
                        feedback.kind === 'success'
                            ? 'bg-success-soft text-success border-success/20'
                            : 'bg-danger-soft text-danger border-danger/20'
                    }`}
                >
                    {feedback.text}
                </div>
            )}
            {warnings.length > 0 && (
                <div className="rounded-xl px-4 py-3 text-sm bg-warning-soft text-warning border border-warning/20 space-y-1">
                    {warnings.map((w, i) => (
                        <p key={i}>{w}</p>
                    ))}
                </div>
            )}

            {entries.length > 0 && (
                <div className="bg-surface rounded-xl p-6 shadow-sm border border-line">
                    <h3 className="font-semibold text-slate-900 mb-3">
                        Produits à soumettre ({entries.length})
                    </h3>
                    <div className="space-y-2 mb-4">
                        {entries.map((entry, i) => (
                            <div key={i} className="flex justify-between items-center py-2 border-b border-line">
                                <div>
                                    <span className="font-medium text-slate-900">{entry.name}</span>
                                    <span className="text-sm text-slate-500 ml-2">({entry.unit})</span>
                                </div>
                                <div className="flex items-center gap-3">
                                    <span className="font-semibold text-slate-900">
                                        {formatMoney(entry.unitPrice, region.currency)}
                                    </span>
                                    <button
                                        onClick={() => removeEntry(i)}
                                        aria-label={`Retirer ${entry.name}`}
                                        className="min-h-11 min-w-11 rounded-lg text-slate-400 hover:text-danger hover:bg-danger-soft transition-colors"
                                    >
                                        ✕
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>
                    <button
                        onClick={submitPrices}
                        disabled={submitting}
                        className="w-full min-h-12 bg-brand-700 text-white py-3 rounded-lg font-semibold hover:bg-brand-900 disabled:opacity-50 transition-colors"
                    >
                        {submitting ? 'Soumission en cours…' : `Soumettre ${entries.length} prix en ${region.currency}`}
                    </button>
                </div>
            )}

            {history.length > 0 && (
                <div className="bg-surface rounded-xl p-6 shadow-sm border border-line">
                    <h3 className="font-semibold text-slate-900 mb-3">
                        Historique de vos soumissions ({history.length})
                    </h3>
                    <div className="divide-y divide-line">
                        {history.map(item => {
                            const badge = SUBMISSION_STATUS_LABELS[item.status] ?? SUBMISSION_STATUS_LABELS.recorded;
                            const curr = (item.currency === 'XOF' || item.currency === 'USD' ? item.currency : 'CDF') as CurrencyCode;
                            return (
                                <div key={item.id} className="py-3 flex flex-wrap items-center justify-between gap-2">
                                    <div>
                                        <p className="font-medium text-slate-900">
                                            {item.name} <span className="text-xs text-slate-500">({item.unit})</span>
                                        </p>
                                        <p className="text-xs text-slate-500">
                                            {new Date(item.submittedAt).toLocaleDateString('fr-FR')}
                                            {item.variancePercent !== undefined && item.variancePercent !== null && (
                                                <span className="ml-2">
                                                    · Écart marché : {item.variancePercent > 0 ? `+${item.variancePercent.toFixed(1)}` : item.variancePercent.toFixed(1)} %
                                                </span>
                                            )}
                                        </p>
                                    </div>
                                    <div className="flex items-center gap-3">
                                        <span className="font-semibold text-slate-900">
                                            {formatMoney(item.unitPrice, curr)}
                                        </span>
                                        <span className={`px-2.5 py-1 rounded-full text-xs font-medium ${badge.style}`}>
                                            {badge.label}
                                        </span>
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
