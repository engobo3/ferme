import { useState, useCallback } from 'react';
import firestore from '@react-native-firebase/firestore';
import functions from '@react-native-firebase/functions';
import NetInfo from '@react-native-community/netinfo';
import type { MaterialTrackingEvent } from '@diaspora-trust/core-logic';

interface TrackingState {
    isSubmitting: boolean;
    error: string | null;
    success: boolean;
}

/**
 * Hook for operators to log material tracking events on-site.
 * Calls the `logMaterialEvent` Cloud Function for server-side geofence and
 * chain-of-custody validation, falling back to offline Firestore queue when disconnected.
 */
export function useMaterialTracking(materialId: string) {
    const [state, setState] = useState<TrackingState>({
        isSubmitting: false,
        error: null,
        success: false,
    });

    const logEvent = useCallback(async (event: {
        type: MaterialTrackingEvent['event'];
        verifiedBy: string;
        photoUrl?: string;
        gpsLocation?: { latitude: number; longitude: number };
        notes?: string;
    }) => {
        setState({ isSubmitting: true, error: null, success: false });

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
                const trackingEvent: MaterialTrackingEvent = {
                    date: Date.now(),
                    event: event.type,
                    verifiedBy: event.verifiedBy,
                    photoUrl: event.photoUrl,
                    gpsLocation: event.gpsLocation,
                    notes: event.notes,
                };

                const nextStatus =
                    event.type === 'installed' ? 'installed' :
                    event.type === 'delivered-site' ? 'delivered' :
                    event.type === 'purchased' ? 'purchased' :
                    event.type === 'damaged' ? 'damaged' :
                    event.type === 'missing' ? 'missing' : undefined;

                const updatePayload: Record<string, unknown> = {
                    trackingEvents: firestore.FieldValue.arrayUnion(trackingEvent),
                    updatedAt: firestore.FieldValue.serverTimestamp(),
                };
                if (nextStatus) updatePayload.status = nextStatus;

                await firestore().collection('materials').doc(materialId).update(updatePayload);
            }

            setState({ isSubmitting: false, error: null, success: true });
        } catch (err) {
            setState({
                isSubmitting: false,
                error: err instanceof Error ? err.message : 'Échec de l’enregistrement de l’événement',
                success: false,
            });
        }
    }, [materialId]);

    return { ...state, logEvent };
}

