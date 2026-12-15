/**
 * Firestore writes on a phone with no network do not fail: they are saved on
 * the device and the returned promise only settles once the server answers,
 * which can be hours later. Awaiting it directly freezes the screen on its
 * spinner. `settleWrite` waits a few seconds and then lets the UI move on.
 *
 * - 'synced': the server accepted the write.
 * - 'queued': saved on the device; it is sent when the network returns.
 * A refusal from the server (security rules) still rejects, when it arrives
 * within the wait; a late refusal is logged.
 */
export type WriteOutcome = 'synced' | 'queued';

export async function settleWrite(write: Promise<unknown>, waitMs = 4000): Promise<WriteOutcome> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<WriteOutcome>((resolve) => {
        timer = setTimeout(() => resolve('queued'), waitMs);
    });
    const done = write.then((): WriteOutcome => 'synced');
    // A late rejection must not become an unhandled promise rejection.
    done.catch((err) => console.warn('Écriture Firestore refusée après coup :', err));
    try {
        return await Promise.race([done, timeout]);
    } finally {
        if (timer) clearTimeout(timer);
    }
}
