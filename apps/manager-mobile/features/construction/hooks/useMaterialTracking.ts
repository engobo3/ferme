import { useState, useCallback } from 'react';
import functions from '@react-native-firebase/functions';
import NetInfo from '@react-native-community/netinfo';
import type { MaterialTrackingEvent } from '@diaspora-trust/core-logic';
import MaterialEventQueue from '../../../services/MaterialEventQueue';

interface TrackingState {
    isSubmitting: boolean;
    error: string | null;
    success: boolean;
    /** True when the last event was saved on the device to be sent later. */
    queued: boolean;
}

/**
 * Hook for operators to log material tracking events on-site.
 * Calls the `logMaterialEvent` Cloud Function for server-side geofence and
 * chain-of-custody validation, queued on the device and replayed through the same function when offline.
 */
export function useMaterialTracking(materialId: string) {
    const [state, setState] = useState<TrackingState>({
        isSubmitting: false,
        error: null,
        success: false,
        queued: false,
    });

    const logEvent = useCallback(async (event: {
        type: MaterialTrackingEvent['event'];
        verifiedBy: string;
        photoUrl?: string;
        gpsLocation?: { latitude: number; longitude: number };
        notes?: string;
    }) => {
        setState({ isSubmitting: true, error: null, success: false, queued: false });
        let queued = false;

        try {
            const net = await NetInfo.fetch();
            if (net.isConnected) {
                const logMaterialEventFn = functions().httpsCallable('logMaterialEvent');
                await logMaterialEventFn({
                    materialId,
                    event: event.type,
                    photoUrl: event.photoUrl,
                    gpsLocation: event.gpsLocation,
                    notes: event.notes,
                });
            } else {
                // Offline: the server owns material records (geofence check), so the
                // event waits on the device and is replayed when the network returns.
                await MaterialEventQueue.enqueue({
                    materialId,
                    event: event.type,
                    photoUrl: event.photoUrl,
                    gpsLocation: event.gpsLocation,
                    notes: event.notes,
                });
                queued = true;
            }

            setState({ isSubmitting: false, error: null, success: true, queued });
        } catch (err) {
            setState({
                isSubmitting: false,
                error: err instanceof Error ? err.message : 'Échec de l’enregistrement de l’événement',
                success: false,
                queued: false,
            });
        }
    }, [materialId]);

    return { ...state, logEvent };
}

