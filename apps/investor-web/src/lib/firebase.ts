// web/lib/firebase.ts
import { initializeApp, getApps } from "firebase/app";
import { getAuth, connectAuthEmulator } from "firebase/auth";
import {
    getFirestore,
    initializeFirestore,
    persistentLocalCache,
    persistentMultipleTabManager,
    connectFirestoreEmulator,
    type Firestore,
} from "firebase/firestore";
import { getFunctions, connectFunctionsEmulator } from "firebase/functions";

const firebaseConfig = {
    apiKey: "AIzaSyAYvafv27-Laxe_-eJSKdWCjqTeymkJ-vg",
    authDomain: "ferme-9b64f.firebaseapp.com",
    projectId: "ferme-9b64f",
    storageBucket: "ferme-9b64f.firebasestorage.app",
    messagingSenderId: "752628531985",
    appId: "1:752628531985:web:9fd44b7aa5498ee1f7c2b0"
};

// Initialize Firebase (Singleton pattern)
const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApps()[0];
const auth = getAuth(app);

let db: Firestore;
if (typeof window !== "undefined") {
    try {
        db = initializeFirestore(app, {
            localCache: persistentLocalCache({
                tabManager: persistentMultipleTabManager(),
            }),
        });
    } catch {
        // Already initialized (HMR)
        db = getFirestore(app);
    }
} else {
    db = getFirestore(app);
}

const functions = getFunctions(app);

// Connect to emulators when NEXT_PUBLIC_USE_EMULATOR=true — never in a
// production build, whatever the env files say (.env.local sets the flag).
if (
    typeof window !== "undefined" &&
    process.env.NODE_ENV !== "production" &&
    process.env.NEXT_PUBLIC_USE_EMULATOR === "true"
) {
    const g = globalThis as unknown as { __investorEmulatorsConnected?: boolean };
    if (!g.__investorEmulatorsConnected) {
        try {
            connectFirestoreEmulator(db, "localhost", 8080);
            connectAuthEmulator(auth, "http://localhost:9099", { disableWarnings: true });
            connectFunctionsEmulator(functions, "localhost", 5001);
            g.__investorEmulatorsConnected = true;
        } catch {
            // Already connected (hot reload)
        }
    }
}

export { app, auth, db, functions };

