"use client";
import { useEffect, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from './firebase';
import { useAuth } from '../components/AuthProvider';

export interface FarmOption {
    id: string;
    name: string;
    ownerId: string;
    managerId: string;
    region: string;
}

/**
 * The farms the signed-in user works with: every farm for an admin, the farms
 * they own for an investor. Tasks, vouchers and materials are scoped to these.
 */
export function useFarms() {
    const { user, role } = useAuth();
    const [farms, setFarms] = useState<FarmOption[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const uid = user?.uid ?? null;
    useEffect(() => {
        if (!uid || (role !== 'admin' && role !== 'funder')) {
            setFarms([]);
            setLoading(false);
            return;
        }
        setLoading(true);
        const q = role === 'admin'
            ? query(collection(db, 'farms'))
            : query(collection(db, 'farms'), where('ownerId', '==', uid));
        return onSnapshot(q, (snap) => {
            setFarms(snap.docs
                .map(d => {
                    const data = d.data();
                    return {
                        id: d.id,
                        name: typeof data.name === 'string' && data.name ? data.name : d.id,
                        ownerId: String(data.ownerId ?? ''),
                        managerId: String(data.managerId ?? ''),
                        region: String(data.region ?? ''),
                    };
                })
                .sort((a, b) => a.name.localeCompare(b.name)));
            setError(null);
            setLoading(false);
        }, (err) => {
            console.error('Farms listener failed:', err);
            setError(err.message || err.code || 'Firestore');
            setLoading(false);
        });
    }, [uid, role]);

    return { farms, loading, error, isAdmin: role === 'admin' };
}
