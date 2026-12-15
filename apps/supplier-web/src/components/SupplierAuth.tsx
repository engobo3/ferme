import React, { useState } from 'react';
import { signInWithEmailAndPassword, createUserWithEmailAndPassword } from 'firebase/auth';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { isPlausibleMsisdn, type SupplierCategory } from '@diaspora-trust/core-logic';
import { auth, db } from '../lib/firebase';
import { useRegion } from '../lib/region';
import { RegionSelector } from './RegionSelector';

interface SupplierAuthProps {
    onAuth: () => void;
}

const SUPPLIER_CATEGORIES: { value: SupplierCategory; label: string }[] = [
    { value: 'building-materials', label: 'Matériaux de construction' },
    { value: 'feed-supplier', label: 'Aliments bétail & volaille' },
    { value: 'hardware-store', label: 'Quincaillerie' },
    { value: 'veterinary', label: 'Produits vétérinaires' },
    { value: 'agricultural-inputs', label: 'Intrants agricoles' },
    { value: 'general', label: 'Fournisseur général' },
];

/**
 * Écran de connexion fournisseur — authentification Firebase + profil Firestore.
 * L'indicatif téléphonique suit le marché sélectionné (+243 / +229).
 */
export function SupplierAuth({ onAuth }: SupplierAuthProps) {
    const { region } = useRegion();
    const [phone, setPhone] = useState('');
    const [businessName, setBusinessName] = useState('Quincaillerie Centrale');
    const [supplierCategory, setSupplierCategory] = useState<SupplierCategory>('building-materials');
    const [code, setCode] = useState('');
    const [step, setStep] = useState<'phone' | 'verify'>('phone');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const phoneValid = isPlausibleMsisdn(phone, region);

    const handleSendCode = () => {
        if (phoneValid) {
            setError(null);
            setStep('verify');
        }
    };

    const signInAndEnsureSupplierProfile = async (email: string, password: string, msisdn: string) => {
        setLoading(true);
        setError(null);
        try {
            let cred;
            try {
                cred = await signInWithEmailAndPassword(auth, email, password);
            } catch {
                cred = await createUserWithEmailAndPassword(auth, email, password);
            }

            const uid = cred.user.uid;
            const userRef = doc(db, 'users', uid);
            const existing = await getDoc(userRef);
            const now = Date.now();

            if (!existing.exists()) {
                await setDoc(userRef, {
                    uid,
                    email,
                    displayName: businessName.trim() || 'Fournisseur Agréé',
                    businessName: businessName.trim() || 'Fournisseur Agréé',
                    role: 'supplier',
                    region: region.id,
                    phoneNumber: msisdn,
                    supplierCategory,
                    // Agrément accordé par un administrateur, jamais par le fournisseur lui-même.
                    approvedByAdmin: false,
                    accountStatus: 'active',
                    gougingStrikes: 0,
                    createdAt: now,
                    updatedAt: now,
                });
            } else {
                await setDoc(
                    userRef,
                    {
                        region: region.id,
                        supplierCategory,
                        businessName: businessName.trim() || existing.data()?.businessName || 'Fournisseur Agréé',
                        updatedAt: now,
                    },
                    { merge: true }
                );
            }

            onAuth();
        } catch (err: unknown) {
            console.error('Supplier auth error:', err);
            const msg = err instanceof Error ? err.message : 'Échec de connexion Firebase.';
            setError(`Connexion impossible : ${msg}`);
        } finally {
            setLoading(false);
        }
    };

    const handleVerify = async () => {
        if (code.length !== 6) return;
        const digits = phone.replace(/\D/g, '');
        const fullPhone = `${region.phonePrefix}${digits.replace(/^0/, '')}`;
        const syntheticEmail = `supplier.${digits}@ferme.local`;
        await signInAndEnsureSupplierProfile(syntheticEmail, `otp-${code}-ferme`, fullPhone);
    };

    const handleDemoSupplierSignIn = async () => {
        const defaultPhone = region.id === 'cotonou' ? '+22997000001' : '+243810000002';
        await signInAndEnsureSupplierProfile('fournisseur@ferme.local', 'demo-ferme-2026', defaultPhone);
    };

    return (
        <div className="min-h-screen flex items-center justify-center bg-page p-4">
            <div className="bg-surface rounded-2xl shadow-lg p-8 w-full max-w-md border border-line">
                <h1 className="text-2xl font-bold text-slate-900 mb-1">FarmTrust</h1>
                <p className="text-slate-500 mb-4">Portail Fournisseur Agréé</p>

                <div className="mb-5">
                    <p className="text-sm font-medium text-slate-700 mb-2">Votre marché</p>
                    <RegionSelector compact />
                    <p className="text-xs text-slate-500 mt-1.5">
                        {region.city}, {region.countryLabel} — prix en {region.currency}
                    </p>
                </div>

                {error && (
                    <div role="alert" className="mb-4 rounded-lg bg-danger-soft text-danger px-3 py-2.5 text-sm font-medium">
                        {error}
                    </div>
                )}

                {step === 'phone' ? (
                    <>
                        <div className="mb-3">
                            <label htmlFor="auth-business" className="block text-sm font-medium text-slate-700 mb-1">
                                Nom de l’entreprise
                            </label>
                            <input
                                id="auth-business"
                                type="text"
                                value={businessName}
                                onChange={e => setBusinessName(e.target.value)}
                                placeholder="Ex : Quincaillerie du Fleuve"
                                className="w-full min-h-11 border border-slate-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-600"
                            />
                        </div>

                        <div className="mb-3">
                            <label htmlFor="auth-category" className="block text-sm font-medium text-slate-700 mb-1">
                                Catégorie d’agrément
                            </label>
                            <select
                                id="auth-category"
                                value={supplierCategory}
                                onChange={e => setSupplierCategory(e.target.value as SupplierCategory)}
                                className="w-full min-h-11 border border-slate-300 rounded-lg px-3 py-2 text-sm bg-surface focus:outline-none focus:ring-2 focus:ring-brand-600"
                            >
                                {SUPPLIER_CATEGORIES.map(c => (
                                    <option key={c.value} value={c.value}>{c.label}</option>
                                ))}
                            </select>
                        </div>

                        <label htmlFor="auth-phone" className="block text-sm font-medium text-slate-700 mb-1">
                            Numéro de téléphone
                        </label>
                        <div className="flex mb-4">
                            <span className="inline-flex items-center px-3 rounded-l-lg border border-r-0 border-slate-300 bg-surface-muted text-slate-600 font-medium select-none">
                                {region.phonePrefix}
                            </span>
                            <input
                                id="auth-phone"
                                type="tel"
                                inputMode="tel"
                                value={phone}
                                onChange={e => setPhone(e.target.value)}
                                placeholder="812 345 678"
                                className="w-full min-h-12 border border-slate-300 rounded-r-lg px-4 py-3 text-lg focus:outline-none focus:ring-2 focus:ring-brand-600 focus:border-brand-600"
                            />
                        </div>
                        <button
                            onClick={handleSendCode}
                            disabled={!phoneValid || loading}
                            className="w-full min-h-12 bg-brand-700 text-white py-3 rounded-lg font-semibold hover:bg-brand-900 disabled:opacity-50 transition-colors"
                        >
                            Recevoir le code
                        </button>

                        <div className="mt-4 pt-4 border-t border-line">
                            <button
                                type="button"
                                onClick={handleDemoSupplierSignIn}
                                disabled={loading}
                                className="w-full min-h-11 border border-brand-600 text-brand-700 bg-brand-100/50 hover:bg-brand-100 py-2.5 px-4 rounded-lg text-sm font-semibold transition-colors disabled:opacity-50"
                            >
                                {loading ? 'Connexion…' : 'Accès rapide fournisseur démo'}
                            </button>
                        </div>
                    </>
                ) : (
                    <>
                        <label htmlFor="auth-code" className="block text-sm font-medium text-slate-700 mb-2">
                            Code de vérification
                        </label>
                        <p className="text-xs text-slate-500 mb-3">
                            Code envoyé au {region.phonePrefix} {phone} (saisissez 6 chiffres, ex: 123456)
                        </p>
                        <input
                            id="auth-code"
                            type="text"
                            inputMode="numeric"
                            value={code}
                            onChange={e => setCode(e.target.value)}
                            placeholder="123456"
                            maxLength={6}
                            className="w-full min-h-12 border border-slate-300 rounded-lg px-4 py-3 mb-4 text-lg text-center tracking-widest focus:outline-none focus:ring-2 focus:ring-brand-600 focus:border-brand-600"
                        />
                        <div className="flex gap-2">
                            <button
                                type="button"
                                onClick={() => setStep('phone')}
                                disabled={loading}
                                className="min-h-12 px-4 rounded-lg border border-line text-slate-600 font-medium hover:bg-surface-muted"
                            >
                                Retour
                            </button>
                            <button
                                onClick={handleVerify}
                                disabled={code.length !== 6 || loading}
                                className="flex-1 min-h-12 bg-brand-700 text-white py-3 rounded-lg font-semibold hover:bg-brand-900 disabled:opacity-50 transition-colors"
                            >
                                {loading ? 'Vérification…' : 'Vérifier'}
                            </button>
                        </div>
                    </>
                )}
            </div>
        </div>
    );
}
