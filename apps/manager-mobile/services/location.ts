import * as Location from 'expo-location';

export interface EvidenceLocation {
    latitude: number;
    longitude: number;
    /** Horizontal accuracy in metres, when the device reports it. */
    accuracy: number | null;
    /** True when Android reports the position comes from a mock-location app. */
    mocked: boolean;
}

/** Positions less precise than this are too vague to prove presence on a plot. */
export const MAX_ACCEPTABLE_ACCURACY_M = 50;

function toEvidence(loc: Location.LocationObject): EvidenceLocation {
    return {
        latitude: loc.coords.latitude,
        longitude: loc.coords.longitude,
        accuracy: typeof loc.coords.accuracy === 'number' ? Math.round(loc.coords.accuracy) : null,
        mocked: loc.mocked === true,
    };
}

/**
 * Current position for stamping a piece of evidence. Never throws: returns
 * null when permission is refused or no fix arrives in time, so the caller
 * decides whether the position is mandatory.
 */
export async function getEvidenceLocation(timeoutMs = 10000): Promise<EvidenceLocation | null> {
    try {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (status !== 'granted') return null;
        const fix = await Promise.race([
            Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
        ]);
        if (fix) return toEvidence(fix);
        // No fresh fix in time: a recent known position is better than nothing.
        const last = await Location.getLastKnownPositionAsync({ maxAge: 2 * 60 * 1000 });
        return last ? toEvidence(last) : null;
    } catch {
        return null;
    }
}
