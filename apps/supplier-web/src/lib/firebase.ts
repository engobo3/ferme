import { initializeApp, getApps } from 'firebase/app';
import { getFirestore, connectFirestoreEmulator } from 'firebase/firestore';
import { getAuth, connectAuthEmulator } from 'firebase/auth';
import { getFunctions, connectFunctionsEmulator } from 'firebase/functions';

const firebaseConfig = {
    apiKey: import.meta.env.VITE_FIREBASE_API_KEY || "AIzaSyAYvafv27-Laxe_-eJSKdWCjqTeymkJ-vg",
    authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || "ferme-9b64f.firebaseapp.com",
    projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || "ferme-9b64f",
    storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || "ferme-9b64f.firebasestorage.app",
    messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || "752628531985",
    appId: import.meta.env.VITE_FIREBASE_APP_ID || "1:752628531985:web:9fd44b7aa5498ee1f7c2b0",
};

export const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApps()[0];
export const db = getFirestore(app);
export const auth = getAuth(app);
export const functions = getFunctions(app);

const useEmulator =
    import.meta.env.VITE_USE_EMULATOR === 'true' ||
    (import.meta.env.DEV && import.meta.env.VITE_USE_EMULATOR !== 'false');

if (typeof window !== 'undefined' && useEmulator) {
    const win = window as unknown as { __FARMTRUST_EMULATORS_CONNECTED__?: boolean };
    if (!win.__FARMTRUST_EMULATORS_CONNECTED__) {
        try {
            connectFirestoreEmulator(db, 'localhost', 8080);
            connectAuthEmulator(auth, 'http://localhost:9099', { disableWarnings: true });
            connectFunctionsEmulator(functions, 'localhost', 5001);
            win.__FARMTRUST_EMULATORS_CONNECTED__ = true;
        } catch {
            // Already connected during HMR
        }
    }
}
