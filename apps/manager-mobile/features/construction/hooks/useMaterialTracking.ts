import { useState, useCallback } from 'react';
import NetInfo from '@react-native-community/netinfo';
import type { MaterialTrackingEvent } from '@diaspora-trust/core-logic';
import MaterialEventQueue, { sendMaterialEvent, type MaterialEventResult } from '../../../services/MaterialEventQueue';

interface TrackingState {
    isSubmitting: boolean;
    error: string | null;
    success: boolean;
    /** True when the last event was saved on the device to be sent later. */
    queued: boolean;
    /** What the server concluded about the event's location (online only). */
    result: MaterialEventResult | null;
}

const IDLE: TrackingState = { isSubmitting: false, error: null, success: false, queued: false, result: null };

/** Errors that mean "no usable network", as opposed to a refusal by the server. */
function isNetworkError(err: unknown): boolean {
    const code = String((err as { code?: string })?.code ?? '');
    return /unavailable|deadline-exceeded|network|retry-limit/.test(code);
}

/**
 * Hook for operators to log material tracking events on-site.
 * The `logMaterialEvent` Cloud Function owns the record (geofence and
 * chain-of-custody checks). Without network the event waits on the device and
 * is replayed through the same function later.
 */
export function useMaterialTracking(materialId: string) {
    const [state, setState] = useState<TrackingState>(IDLE);

    const logEvent = useCallback(async (event: {
        type: MaterialTrackingEvent['event'];
        /** Local file URI of the proof photo, if one was taken. */
        localPhotoPath?: string;
        gpsLocation?: { latitude: number; longitude: number };
        notes?: string;
    }) => {
        if (!event.gpsLocation) {
            // The server refuses an event without a position: say so before sending.
            setState({ ...IDLE, error: 'Capturez la position GPS avant d’enregistrer.' });
            return;
        }
        setState({ ...IDLE, isSubmitting: true });

        const payload = {
            materialId,
            event: event.type,
            localPhotoPath: event.localPhotoPath,
            gpsLocation: event.gpsLocation,
            notes: event.notes,
        };

        try {
            const net = await NetInfo.fetch();
            if (net.isConnected !== false) {
                try {
                    const result = await sendMaterialEvent(payload);
                    setState({ ...IDLE, success: true, result });
                    return;
                } catch (err) {
                    // A weak signal often reports "connected" and then fails: queue it.
                    if (!isNetworkError(err)) throw err;
                }
            }
            await MaterialEventQueue.enqueue(payload);
            setState({ ...IDLE, success: true, queued: true });
        } catch (err) {
            setState({
                ...IDLE,
                error: err instanceof Error ? err.message : 'Échec de l’enregistrement de l’événement',
            });
        }
    }, [materialId]);

    return { ...state, logEvent };
}
