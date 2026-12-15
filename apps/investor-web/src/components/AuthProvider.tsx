"use client";
import { createContext, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { doc, onSnapshot } from 'firebase/firestore';
import { auth, db } from '../lib/firebase';
import type { UserRole } from '@diaspora-trust/core-logic';

interface AuthContext {
    user: User | null;
    role: UserRole | null;
    /** Whether a users/{uid} profile document exists for the signed-in user. */
    hasProfile: boolean;
    /** True while a self-registered account waits for an administrator to activate it. */
    pendingApproval: boolean;
    /** True when an administrator has suspended the account. */
    suspended: boolean;
    loading: boolean;
    /** Set when the profile could not be read (e.g. permission denied, offline). */
    error: Error | null;
}

const AuthCtx = createContext<AuthContext>({
    user: null, role: null, hasProfile: false, pendingApproval: false, suspended: false, loading: true, error: null,
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
    const [user, setUser] = useState<User | null>(null);
    const [role, setRole] = useState<UserRole | null>(null);
    const [hasProfile, setHasProfile] = useState(false);
    const [accountStatus, setAccountStatus] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<Error | null>(null);

    useEffect(() => {
        let unsubProfile: (() => void) | null = null;

        const unsubAuth = onAuthStateChanged(auth, (firebaseUser) => {
            setUser(firebaseUser);
            setError(null);
            // Clean up previous profile listener
            if (unsubProfile) { unsubProfile(); unsubProfile = null; }

            if (firebaseUser) {
                // Never expose a previous account's role while this one resolves.
                setRole(null);
                setHasProfile(false);
                setAccountStatus(null);
                setLoading(true);
                // Use onSnapshot instead of getDoc so we pick up the user doc
                // even if it's created after auth (e.g. during sign-up race)
                unsubProfile = onSnapshot(
                    doc(db, 'users', firebaseUser.uid),
                    (snap) => {
                        const r = snap.data()?.role as UserRole | undefined;
                        setRole(r ?? null);
                        setHasProfile(snap.exists());
                        setAccountStatus((snap.data()?.accountStatus as string | undefined) ?? null);
                        setError(null);
                        setLoading(false);
                    },
                    (err) => {
                        // Without this the app would sit on the spinner forever.
                        console.error('Profile listener failed:', err);
                        setRole(null);
                        setHasProfile(false);
                        setAccountStatus(null);
                        setError(err);
                        setLoading(false);
                    },
                );
            } else {
                setRole(null);
                setHasProfile(false);
                setAccountStatus(null);
                setLoading(false);
            }
        });

        return () => {
            unsubAuth();
            if (unsubProfile) unsubProfile();
        };
    }, []);

    const value: AuthContext = {
        user, role, hasProfile, loading, error,
        pendingApproval: accountStatus === 'pending',
        suspended: accountStatus === 'suspended',
    };
    return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

export function useAuth() {
    return useContext(AuthCtx);
}
