import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
// SDK 54: the classic file API lives under /legacy; the same calls on the main
// entry point throw at runtime.
import * as FileSystem from 'expo-file-system/legacy';
import storage from '@react-native-firebase/storage';
import firestore from '@react-native-firebase/firestore';
import auth from '@react-native-firebase/auth';

const QUEUE_KEY = 'MEDIA_UPLOAD_QUEUE';
const MAX_RETRIES = 5;
const OUTBOX_DIR = `${FileSystem.documentDirectory ?? ''}outbox/`;

export interface MediaJob {
    id: string;
    localPath: string; // file:///...
    storagePath: string; // evidence/task-123/img.jpg
    firestoreCollection: string;
    firestoreId: string;
    fieldName: string; // 'evidence' usually, but could be 'profilePic'
    metadata: any; // { type: 'photo' | 'video', taskId: '...' }
    status: 'pending' | 'uploading' | 'failed' | 'completed';
    retryCount: number;
    createdAt: number;
    /** Account that captured the evidence; only that account uploads it. */
    ownerUid?: string | null;
    /** Why the last attempt failed, for the operator. */
    lastError?: string;
}

/** Camera libraries return bare paths; the file and storage APIs want a URI. */
export function toFileUri(path: string): string {
    return /^[a-z]+:\/\//i.test(path) ? path : `file://${path}`;
}

/** A job that stopped retrying and needs the operator to press "retry". */
export function isStuck(job: MediaJob): boolean {
    return job.status === 'failed' && job.retryCount >= MAX_RETRIES;
}

class MediaQueueService {
    private listeners: ((queue: MediaJob[]) => void)[] = [];
    private processingPromise: Promise<void> | null = null;
    private rerun = false;

    constructor() {
        // Auto-start processing when network comes online
        NetInfo.addEventListener(state => {
            if (state.isConnected !== false) {
                void this.processQueue();
            }
        });
    }

    // Subscribe to queue changes
    subscribe(listener: (queue: MediaJob[]) => void) {
        this.listeners.push(listener);
        this.getQueue().then(queue => listener(queue)); // Initial emit
        return () => {
            this.listeners = this.listeners.filter(l => l !== listener);
        };
    }

    notifyListeners(queue: MediaJob[]) {
        this.listeners.forEach(l => l(queue));
    }

    async getPendingCount(): Promise<number> {
        return (await this.getQueue()).filter(j => j.status !== 'completed').length;
    }

    // Helper for UI
    async getJobsForTask(taskId: string): Promise<MediaJob[]> {
        const queue = await this.getQueue();
        return queue.filter(j => j.firestoreId === taskId);
    }

    // 1. Add Job to Queue (Called by UI)
    async addJob(jobData: Omit<MediaJob, 'id' | 'status' | 'retryCount' | 'createdAt'>) {
        const id = `${Date.now()}-${Math.random().toString(36).substring(2, 11)}`;

        // Camera files sit in the cache folder, which the system may empty before
        // the upload happens. Keep our own copy until the evidence is on the server.
        let localPath = toFileUri(jobData.localPath);
        try {
            const ext = (jobData.storagePath.match(/\.[a-z0-9]+$/i) ?? ['.bin'])[0];
            await FileSystem.makeDirectoryAsync(OUTBOX_DIR, { intermediates: true });
            const kept = `${OUTBOX_DIR}${id}${ext}`;
            await FileSystem.copyAsync({ from: localPath, to: kept });
            localPath = kept;
        } catch (err) {
            console.warn('[MediaQueue] Could not copy to the outbox, using the original file:', err);
        }

        const newJob: MediaJob = {
            ...jobData,
            ownerUid: auth().currentUser?.uid ?? null,
            localPath,
            id,
            status: 'pending',
            retryCount: 0,
            createdAt: Date.now(),
        };

        const queue = await this.getQueue();
        queue.push(newJob);
        await this.saveQueue(queue);

        // Try to process immediately
        void this.processQueue();
    }

    /** Operator asked to try again: give every stopped job a fresh set of attempts. */
    async retryFailed(firestoreId?: string) {
        const queue = await this.getQueue();
        let changed = false;
        for (const job of queue) {
            if (job.status === 'failed' && (!firestoreId || job.firestoreId === firestoreId)) {
                job.status = 'pending';
                job.retryCount = 0;
                changed = true;
            }
        }
        if (changed) await this.saveQueue(queue);
        void this.processQueue();
    }

    // 2. Main Processor — one run at a time; a request made during a run triggers another pass.
    async processQueue() {
        if (this.processingPromise) {
            this.rerun = true;
            return;
        }
        this.processingPromise = (async () => {
            do {
                this.rerun = false;
                await this._processQueueInner();
            } while (this.rerun);
        })();
        try { await this.processingPromise; } finally { this.processingPromise = null; }
    }

    private async _processQueueInner() {
        const net = await NetInfo.fetch();
        if (net.isConnected === false) return;

        const uid = auth().currentUser?.uid;
        if (!uid) return; // signed out: nothing may be uploaded

        const queue = await this.getQueue();
        // 'uploading' here means the app was closed mid-upload: start that job again.
        // Evidence captured by another account on this phone waits for that account.
        const pendingJobs = queue.filter(
            j => (!j.ownerUid || j.ownerUid === uid)
                && (j.status === 'uploading'
                    || ((j.status === 'pending' || j.status === 'failed') && j.retryCount < MAX_RETRIES))
        );

        for (const job of pendingJobs) {
            const currentNet = await NetInfo.fetch();
            if (currentNet.isConnected === false) break;

            await this.processJob(job);
        }
    }

    // 3. Process Single Job
    private async processJob(job: MediaJob) {
        try {
            await this.updateJob(job.id, { status: 'uploading' });

            // A. Check if file exists
            const localUri = toFileUri(job.localPath);
            const fileInfo = await FileSystem.getInfoAsync(localUri);
            if (!fileInfo.exists) {
                // Nothing left to send. Keep the job visible as failed instead of
                // dropping the evidence without a word.
                await this.updateJob(job.id, {
                    status: 'failed',
                    retryCount: MAX_RETRIES,
                    lastError: 'Fichier introuvable sur le téléphone. Reprenez la photo ou la vidéo.',
                });
                return;
            }

            // B. Upload to Firebase Storage
            const reference = storage().ref(job.storagePath);
            await reference.putFile(localUri);
            const downloadUrl = await reference.getDownloadURL();

            // C. Update Firestore
            if (job.fieldName === 'evidence') {
                const isVideo = String(job.metadata?.type || '').startsWith('video') || job.storagePath.endsWith('.mp4');
                const mediaFields = isVideo
                    ? { videoUrl: downloadUrl, url: downloadUrl }
                    : { photoUrl: downloadUrl, url: downloadUrl };

                await firestore().collection(job.firestoreCollection).doc(job.firestoreId).update({
                    evidence: firestore.FieldValue.arrayUnion({
                        // When the evidence was captured, not when it reached the server.
                        timestamp: job.createdAt,
                        ...job.metadata,
                        ...mediaFields,
                        uploadedAt: Date.now(),
                        source: 'offline-queue',
                        networkType: (await NetInfo.fetch()).type, // Track if uploaded via Starlink/WiFi or Cell
                    }),
                    updatedAt: Date.now(),
                });
            } else {
                // Generic field update
                await firestore().collection(job.firestoreCollection).doc(job.firestoreId).update({
                    [job.fieldName]: downloadUrl
                });
            }

            await this.removeJob(job.id);
            if (localUri.startsWith(OUTBOX_DIR)) {
                await FileSystem.deleteAsync(localUri, { idempotent: true }).catch(() => {});
            }
        } catch (error) {
            console.error(`[MediaQueue] Failed ${job.id}`, error);
            const code = String((error as { code?: string })?.code ?? '');
            const refused = code.includes('permission-denied') || code.includes('unauthorized');
            await this.updateJob(job.id, {
                status: 'failed',
                // The server refusing (task closed, no access) will not change on retry.
                retryCount: refused ? MAX_RETRIES : job.retryCount + 1,
                lastError: refused
                    ? 'Refusé par le serveur : la tâche n’accepte plus de preuves.'
                    : 'Envoi impossible pour le moment.',
            });
        }
    }

    // Helpers
    private async getQueue(): Promise<MediaJob[]> {
        try {
            const json = await AsyncStorage.getItem(QUEUE_KEY);
            const parsed = json ? JSON.parse(json) : [];
            return Array.isArray(parsed) ? parsed : [];
        } catch {
            return [];
        }
    }

    private async saveQueue(queue: MediaJob[]) {
        await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
        this.notifyListeners(queue);
    }

    private async removeJob(id: string) {
        const queue = await this.getQueue();
        const newQueue = queue.filter(j => j.id !== id);
        await this.saveQueue(newQueue);
    }

    private async updateJob(id: string, patch: Partial<MediaJob>) {
        const queue = await this.getQueue();
        const index = queue.findIndex(j => j.id === id);
        if (index > -1) {
            queue[index] = { ...queue[index], ...patch };
            await this.saveQueue(queue);
        }
    }
}

export const mediaQueue = new MediaQueueService();
