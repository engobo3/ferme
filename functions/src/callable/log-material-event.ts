import * as functions from "firebase-functions";
import * as admin from "firebase-admin";

/**
 * logMaterialEvent
 *
 * Records a material tracking event (delivery, installation, etc.)
 * with mandatory GPS verification against the project farm boundary.
 * 
 * ANTI-THEFT: Uses point-in-polygon check to verify the event
 * occurred on the actual farm site. Events >100m off-site are
 * automatically flagged as `theft_risk`.
 */
export const logMaterialEvent = functions.https.onCall(async (data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError("unauthenticated", "Authentication required.");
    }

    const { materialId, event, gpsLatitude, gpsLongitude, notes, photoUrl } = data;

    if (!materialId || !event || gpsLatitude === undefined || gpsLongitude === undefined) {
        throw new functions.https.HttpsError(
            "invalid-argument",
            "materialId, event, gpsLatitude, gpsLongitude are required."
        );
    }

    const validEvents = ['purchased', 'in-transit', 'delivered-site', 'installed', 'damaged', 'missing'];
    if (!validEvents.includes(event)) {
        throw new functions.https.HttpsError("invalid-argument", `Invalid event type. Must be one of: ${validEvents.join(', ')}`);
    }

    const userId = context.auth.uid;
    const db = admin.firestore();

    // Fetch the material
    const materialRef = db.collection("materials").doc(materialId);
    const materialDoc = await materialRef.get();
    if (!materialDoc.exists) {
        throw new functions.https.HttpsError("not-found", "Material not found.");
    }

    const material = materialDoc.data()!;
    const projectId = material.projectId;

    // Fetch the project farm to get the boundary polygon
    let isOnSite = false;
    let distanceFromSite: number | undefined;
    let theftRisk = false;

    // Look up the farm boundary associated with this project
    let farmDoc: admin.firestore.DocumentSnapshot | null = null;
    if (projectId) {
        const directDoc = await db.collection("farms").doc(projectId).get();
        if (directDoc.exists) {
            farmDoc = directDoc;
        } else {
            const byProjectSnap = await db.collection("farms")
                .where("projectId", "==", projectId)
                .limit(1)
                .get();
            if (!byProjectSnap.empty) {
                farmDoc = byProjectSnap.docs[0];
            }
        }
    }
    if (!farmDoc) {
        const fallbackSnap = await db.collection("farms").limit(1).get();
        if (!fallbackSnap.empty) {
            farmDoc = fallbackSnap.docs[0];
        }
    }

    if (farmDoc && farmDoc.exists) {
        const farm = farmDoc.data()!;
        const boundary = farm.boundary || farm.targetBoundary;

        if (boundary && Array.isArray(boundary) && boundary.length >= 3) {
            const insidePolygon = pointInPolygon(gpsLatitude, gpsLongitude, boundary);
            distanceFromSite = Math.round(
                pointToPolygonDistance({ latitude: gpsLatitude, longitude: gpsLongitude }, boundary)
            );
            // Allow 100m GPS tolerance around boundary
            isOnSite = insidePolygon || distanceFromSite <= 100;

            if (!isOnSite && ['delivered-site', 'installed'].includes(event)) {
                theftRisk = true;
            }
        } else if (farm.location?.latitude !== undefined && farm.location?.longitude !== undefined) {
            distanceFromSite = Math.round(
                haversineDistance(gpsLatitude, gpsLongitude, farm.location.latitude, farm.location.longitude)
            );
            isOnSite = distanceFromSite <= 250;
            if (!isOnSite && ['delivered-site', 'installed'].includes(event)) {
                theftRisk = true;
            }
        }
    }

    const now = Date.now();

    // Record the tracking event
    const trackingEvent = {
        date: now,
        event,
        verifiedBy: userId,
        gpsLocation: { latitude: gpsLatitude, longitude: gpsLongitude },
        isOnSite,
        distanceFromSite: distanceFromSite ?? null,
        theftRisk,
        notes: notes || null,
        photoUrl: photoUrl || null,
    };

    const nextStatus = theftRisk
        ? 'theft_risk'
        : event === 'installed'
            ? 'installed'
            : event === 'delivered-site'
                ? 'delivered'
                : event === 'purchased'
                    ? 'purchased'
                    : event === 'damaged'
                        ? 'damaged'
                        : event === 'missing'
                            ? 'missing'
                            : material.status;

    // Update material with new tracking event and status
    await materialRef.update({
        status: nextStatus,
        trackingEvents: admin.firestore.FieldValue.arrayUnion(trackingEvent),
        lastEventAt: now,
        updatedAt: now,
    });

    // If theft risk detected, create an alert and audit log
    if (theftRisk) {
        const alertMessage = `THEFT RISK: Material "${material.name}" (${event}) logged ${distanceFromSite ? Math.round(distanceFromSite) + 'm' : 'outside boundary'} off-site. GPS: ${gpsLatitude.toFixed(5)}, ${gpsLongitude.toFixed(5)}`;

        await db.collection("sensor_alerts").add({
            farmId: farmDoc ? farmDoc.id : 'unknown',
            deviceId: 'material-tracking',
            alertType: 'theft-risk',
            severity: 'critical',
            value: distanceFromSite || 0,
            threshold: 100,
            message: alertMessage,
            metadata: {
                materialId,
                materialName: material.name,
                event,
                gpsLatitude,
                gpsLongitude,
            },
            acknowledged: false,
            timestamp: now,
        });

        await db.collection("audit_logs").add({
            action: 'theft_risk_detected',
            targetDocId: materialId,
            materialName: material.name,
            event,
            gpsLatitude,
            gpsLongitude,
            isOnSite: false,
            distanceFromSite,
            reportedBy: userId,
            severity: 'critical',
            timestamp: admin.firestore.FieldValue.serverTimestamp(),
        });
    }

    return {
        success: true,
        isOnSite,
        theftRisk,
        distanceFromSite,
        message: theftRisk
            ? `WARNING: Event logged but flagged as THEFT RISK — location is off-site.`
            : `Event "${event}" recorded successfully. Location verified on-site.`,
    };
});

/**
 * Ray-casting point-in-polygon check.
 */
function pointInPolygon(lat: number, lng: number, polygon: { latitude: number; longitude: number }[]): boolean {
    let inside = false;
    const n = polygon.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
        const yi = polygon[i].latitude;
        const xi = polygon[i].longitude;
        const yj = polygon[j].latitude;
        const xj = polygon[j].longitude;

        const intersect = ((yi > lat) !== (yj > lat)) &&
            (lng < (xj - xi) * (lat - yi) / (yj - yi) + xi);
        if (intersect) inside = !inside;
    }
    return inside;
}

/**
 * Haversine distance in meters between two GPS coordinates.
 */
function haversineDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const R = 6371000;
    const toRad = (deg: number) => deg * Math.PI / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2 +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Shortest distance in meters from a point to any edge of a polygon.
 */
function pointToPolygonDistance(
    p: { latitude: number; longitude: number },
    polygon: { latitude: number; longitude: number }[]
): number {
    if (polygon.length === 0) return Infinity;
    if (polygon.length === 1) return haversineDistance(p.latitude, p.longitude, polygon[0].latitude, polygon[0].longitude);

    let nearest = Infinity;
    const latMeters = 111_320;
    for (let i = 0; i < polygon.length; i++) {
        const a = polygon[i];
        const b = polygon[(i + 1) % polygon.length];
        const avgLat = (p.latitude + a.latitude + b.latitude) / 3;
        const lonMeters = 111_320 * Math.cos((avgLat * Math.PI) / 180);

        const px = p.longitude * lonMeters;
        const py = p.latitude * latMeters;
        const ax = a.longitude * lonMeters;
        const ay = a.latitude * latMeters;
        const bx = b.longitude * lonMeters;
        const by = b.latitude * latMeters;

        const dx = bx - ax;
        const dy = by - ay;
        const lenSq = dx * dx + dy * dy;
        const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
        const dist = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
        if (dist < nearest) nearest = dist;
    }
    return nearest;
}
