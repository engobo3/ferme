import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import functions from '@react-native-firebase/functions';

const QUEUE_KEY = 'MATERIAL_EVENT_QUEUE';

export interface MaterialEventPayload {
    materialId: string;
    event: string;
    photoUrl?: string;
    gpsLocation?: { latitude: number; longitude: number };
    notes?: string;
}

interface QueuedMaterialEvent extends MaterialEventPayload {
    id: string;
    /** When the operator recorded the event on site (device clock). */
    occurredAt: number;
}

/** Server refusals that will never succeed on retry: drop instead of looping. */
const PERMANENT_ERROR_CODES = [
    'invalid-argument', 'permission-denied', 'not-found', 'failed-precondition', 'unauthenticated',
];

/**
 * Offline queue for chain-of-custody events.
 *
 * Material records can only be changed by the `logMaterialEvent` Cloud
 * Function (it runs the geofence check), so an event recorded without network
 * is stored on the device and replayed through that function once the phone
 * is back online. Nothing is written to Firestore directly.
 */
class MaterialEventQueue {
    private flushing: Promise<void> | null = null;

    constructor() {
        NetInfo.addEventListener(state => {
            if (state.isConnected) void this.flush();
        });
    }

    private async read(): Promise<QueuedMaterialEvent[]> {
        try {
            const raw = await AsyncStorage.getItem(QUEUE_KEY);
            const parsed = raw ? JSON.parse(raw) : [];
            return Array.isArray(parsed) ? parsed : [];
        } catch {
            return [];
        }
    }

    private async write(queue: QueuedMaterialEvent[]) {
        await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
    }

    async pendingCount(): Promise<number> {
        return (await this.read()).length;
    }

    async enqueue(payload: MaterialEventPayload): Promise<void> {
        const queue = await this.read();
        queue.push({
            ...payload,
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
            occurredAt: Date.now(),
        });
        await this.write(queue);
    }

    /** Send queued events in order; stops at the first transient failure. */
    flush(): Promise<void> {
        if (!this.flushing) {
            this.flushing = this.run().finally(() => { this.flushing = null; });
        }
        return this.flushing;
    }

    private async run() {
        const logFn = functions().httpsCallable('logMaterialEvent');
        for (;;) {
            const queue = await this.read();
            const next = queue[0];
            if (!next) return;
            try {
                const { id: _id, ...payload } = next;
                await logFn(payload);
            } catch (err) {
                const code = String((err as { code?: string })?.code ?? '').replace(/^functions\//, '');
                if (!PERMANENT_ERROR_CODES.includes(code)) return; // retry on next reconnect
                console.warn(`Événement matériau refusé par le serveur (${code}), abandonné :`, next.materialId);
            }
            // Re-read before removing: enqueue() may have appended meanwhile.
            const current = await this.read();
            await this.write(current.filter(e => e.id !== next.id));
        }
    }
}

export default new MaterialEventQueue();
