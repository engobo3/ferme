import React, { useEffect, useState } from 'react';
import { onAuthStateChanged, signOut, type User as FirebaseUser } from 'firebase/auth';
import { SupplierAuth } from './components/SupplierAuth';
import { RegionSelector } from './components/RegionSelector';
import { RegionProvider, useRegion } from './lib/region';
import { doc, onSnapshot } from 'firebase/firestore';
import { auth, db } from './lib/firebase';
import { VoucherScanner } from './features/voucher-redeem/VoucherScanner';
import { PriceSubmission } from './features/inventory/PriceSubmission';

type Tab = 'vouchers' | 'prices';

function AppShell() {
    const [user, setUser] = useState<FirebaseUser | null>(null);
    const [authLoading, setAuthLoading] = useState(true);
    const [activeTab, setActiveTab] = useState<Tab>('vouchers');
    const { region } = useRegion();
    // null until the profile has loaded; vouchers can only be redeemed once an
    // administrator has approved the supplier.
    const [approved, setApproved] = useState<boolean | null>(null);

    const uid = user?.uid ?? null;
    useEffect(() => {
        setApproved(null);
        if (!uid) return;
        return onSnapshot(
            doc(db, 'users', uid),
            (snap) => setApproved(snap.data()?.approvedByAdmin === true),
            (err) => console.error('Profil fournisseur illisible :', err),
        );
    }, [uid]);

    useEffect(() => {
        const unsub = onAuthStateChanged(auth, (firebaseUser) => {
            setUser(firebaseUser);
            setAuthLoading(false);
        });
        return () => unsub();
    }, []);

    if (authLoading) {
        return (
            <div className="min-h-screen flex items-center justify-center bg-page text-slate-600 text-sm">
                Chargement…
            </div>
        );
    }

    if (!user) {
        return <SupplierAuth onAuth={() => setUser(auth.currentUser)} />;
    }

    const tabs: { id: Tab; label: string }[] = [
        { id: 'vouchers', label: 'Bons d’achat' },
        { id: 'prices', label: 'Soumettre les prix' },
    ];

    return (
        <div className="min-h-screen bg-page">
            <header className="bg-surface border-b border-line px-4 sm:px-6 py-3">
                <div className="flex flex-wrap items-center justify-between gap-3 max-w-4xl mx-auto">
                    <div>
                        <h1 className="text-xl font-bold text-slate-900">FarmTrust Fournisseur</h1>
                        <p className="text-xs text-slate-500">
                            {region.city} · {region.countryLabel} · devise {region.currency}
                        </p>
                    </div>

                    <RegionSelector />

                    <div className="flex items-center gap-2">
                        <nav className="flex gap-2" role="tablist" aria-label="Navigation principale">
                            {tabs.map(tab => (
                                <button
                                    key={tab.id}
                                    role="tab"
                                    aria-selected={activeTab === tab.id}
                                    onClick={() => setActiveTab(tab.id)}
                                    className={`min-h-11 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                                        activeTab === tab.id
                                            ? 'bg-brand-100 text-brand-700'
                                            : 'text-slate-600 hover:bg-surface-muted'
                                    }`}
                                >
                                    {tab.label}
                                </button>
                            ))}
                        </nav>
                        <button
                            onClick={() => signOut(auth)}
                            className="min-h-11 px-3 py-2 rounded-lg text-xs font-medium text-slate-500 hover:text-danger hover:bg-danger-soft transition-colors"
                            title="Se déconnecter"
                        >
                            Déconnexion
                        </button>
                    </div>
                </div>
            </header>

            <main className="max-w-4xl mx-auto p-4 sm:p-6">
                {approved === false && (
                    <div role="status" className="mb-4 rounded-lg bg-danger-soft text-danger px-3 py-2.5 text-sm font-medium">
                        Votre compte est en attente d’agrément par un administrateur. Vous pourrez encaisser
                        des bons d’achat dès qu’il sera validé.
                    </div>
                )}
                {activeTab === 'vouchers' && <VoucherScanner />}
                {activeTab === 'prices' && <PriceSubmission />}
            </main>
        </div>
    );
}

export default function App() {
    return (
        <RegionProvider>
            <AppShell />
        </RegionProvider>
    );
}
