import React, { useState, useEffect, useRef } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Alert, ActivityIndicator } from 'react-native';
import MapView, { Polyline, Polygon, Marker, PROVIDER_DEFAULT } from 'react-native-maps';
import * as Location from 'expo-location';
import { router, useLocalSearchParams } from 'expo-router';
import * as turf from '@turf/turf';
import firestore from '@react-native-firebase/firestore';
import auth from '@react-native-firebase/auth';
import { Ionicons } from '@expo/vector-icons';
import { Task } from '@diaspora-trust/core-logic';
import { colors, palette, spacing, radius, typeScale, MIN_TOUCH_TARGET } from '@diaspora-trust/shared-ui';
import { settleWrite } from '../services/firestoreWrite';

/** GPS fixes vaguer than this are not recorded as boundary points. */
const MAX_POINT_ACCURACY_M = 20;
/** How close to a predefined corner the operator must stand to confirm it. */
const CORNER_RADIUS_M = 20;

interface Coordinate {
    latitude: number;
    longitude: number;
}

type Mode = 'tracking' | 'pinning' | 'hybrid';

export default function WalkToMeasureScreen() {
    const { taskId } = useLocalSearchParams();
    const [hasPermission, setHasPermission] = useState<boolean | null>(null);
    const [isMeasuring, setIsMeasuring] = useState(false);
    const [coordinates, setCoordinates] = useState<Coordinate[]>([]);
    const [currentArea, setCurrentArea] = useState<number | null>(null); // In Hectares
    const [saving, setSaving] = useState(false);
    const [userLocation, setUserLocation] = useState<Coordinate | null>(null);
    const [mode, setMode] = useState<Mode>('tracking');
    const [targetBoundary, setTargetBoundary] = useState<Coordinate[]>([]);
    const [taskFarmId, setTaskFarmId] = useState<string | null>(null);
    // Latest GPS accuracy (m) and whether any fix came from a mock-location app.
    const [accuracy, setAccuracy] = useState<number | null>(null);
    const mockedSeen = useRef(false);
    // Hybrid mode: where the operator actually stood at each predefined corner.
    const [verifiedCorners, setVerifiedCorners] = useState<Record<number, Coordinate>>({});

    const mapRef = useRef<MapView>(null);
    const locationSubscription = useRef<Location.LocationSubscription | null>(null);
    const isMeasuringRef = useRef(isMeasuring);
    isMeasuringRef.current = isMeasuring;
    const modeRef = useRef(mode);
    modeRef.current = mode;

    // Load Task Data for Hybrid Mode
    useEffect(() => {
        if (!taskId) return;
        firestore().collection('tasks').doc(taskId as string).get().then(doc => {
            if (doc.exists()) {
                const data = doc.data() as Task;
                setTaskFarmId(typeof data.farmId === 'string' ? data.farmId : null);
                if (data.targetBoundary && data.targetBoundary.length > 2) {
                    setTargetBoundary(data.targetBoundary);
                    setMode('hybrid'); // Auto-switch if ghost polygon exists
                    Alert.alert('Mode hybride', 'Une limite a été prédéfinie. Rendez-vous à chaque coin pour la vérifier.');
                }
            }
        }).catch((err) => console.warn('Tâche illisible :', err));
    }, [taskId]);

    useEffect(() => {
        (async () => {
            const { status } = await Location.requestForegroundPermissionsAsync();
            setHasPermission(status === 'granted');
            if (status !== 'granted') {
                Alert.alert('L’accès à la position a été refusé');
                return;
            }

            // Get initial location
            const location = await Location.getCurrentPositionAsync({});
            const initialCoord = {
                latitude: location.coords.latitude,
                longitude: location.coords.longitude,
            };
            setUserLocation(initialCoord);
            mapRef.current?.animateToRegion({
                ...initialCoord,
                latitudeDelta: 0.005,
                longitudeDelta: 0.005,
            }, 500);

            // Start watching regardless of measuring state, just to show blue dot
            locationSubscription.current = await Location.watchPositionAsync(
                {
                    accuracy: Location.Accuracy.BestForNavigation,
                    distanceInterval: 2,
                },
                (loc) => {
                    const newCoord = {
                        latitude: loc.coords.latitude,
                        longitude: loc.coords.longitude,
                    };
                    setUserLocation(newCoord);
                    const acc = typeof loc.coords.accuracy === 'number' ? loc.coords.accuracy : null;
                    setAccuracy(acc);
                    if (loc.mocked) mockedSeen.current = true;

                    // A vague fix would draw a boundary that is not where the operator walked.
                    const precise = acc === null || acc <= MAX_POINT_ACCURACY_M;
                    if (isMeasuringRef.current && modeRef.current === 'tracking' && precise && !loc.mocked) {
                        setCoordinates((prev) => [...prev, newCoord]);
                    }
                }
            );
        })();

        return () => {
            if (locationSubscription.current) {
                locationSubscription.current.remove();
            }
        };
    }, []); // Stable — uses refs for mutable state

    const startMeasuring = async () => {
        if (!hasPermission) return;
        mockedSeen.current = false;
        setIsMeasuring(true);
        setCoordinates([]);
        setCurrentArea(null);
    };

    const stopMeasuring = () => {
        const distinct = new Set(coordinates.map(c => `${c.latitude.toFixed(6)},${c.longitude.toFixed(6)}`));
        if (distinct.size < 3) {
            // Keep measuring: stopping here would throw away the points already taken.
            Alert.alert('Pas assez de points', 'Il faut au moins 3 points distincts. Continuez le tour du terrain.');
            return;
        }
        setIsMeasuring(false);
        const area = calculateArea();
        if (area === null) {
            Alert.alert('Mesure invalide', 'Le tracé ne forme pas une surface. Recommencez le tour du terrain.');
            setCurrentArea(null);
            setCoordinates([]);
        }
    };

    const preciseEnough = () => {
        if (mockedSeen.current) {
            Alert.alert('Position simulée', 'Une application de fausse position est active. Désactivez-la pour mesurer.');
            return false;
        }
        if (accuracy !== null && accuracy > MAX_POINT_ACCURACY_M) {
            Alert.alert('Signal GPS imprécis', `Précision actuelle : ± ${Math.round(accuracy)} m. Attendez un meilleur signal (± ${MAX_POINT_ACCURACY_M} m ou mieux).`);
            return false;
        }
        return true;
    };

    const dropPin = () => {
        if (!userLocation || !preciseEnough()) return;
        setCoordinates(prev => [...prev, userLocation]);
    };

    const undoLastPin = () => {
        setCoordinates(prev => prev.slice(0, -1));
    };

    const calculateArea = (coordsToUse = coordinates): number | null => {
        try {
            return computeArea(coordsToUse);
        } catch (err) {
            console.warn('Surface incalculable :', err);
            return null;
        }
    };

    const computeArea = (coordsToUse: Coordinate[]): number => {
        // Close the polygon
        const closedCoords = [...coordsToUse];
        if (
            closedCoords.length > 0 &&
            (closedCoords[0].latitude !== closedCoords[closedCoords.length - 1].latitude ||
                closedCoords[0].longitude !== closedCoords[closedCoords.length - 1].longitude)
        ) {
            closedCoords.push(closedCoords[0]);
        }

        const turfCoords = closedCoords.map(c => [c.longitude, c.latitude]);
        const polygon = turf.polygon([turfCoords]);
        const areaSqMeters = turf.area(polygon);
        const areaHectares = areaSqMeters / 10000;

        setCurrentArea(areaHectares);
        return areaHectares;
    };

    // Hybrid mode: the predefined boundary is only confirmed once the operator
    // has stood at EVERY corner. What gets saved is where they actually stood,
    // so the dashboard can compare the plan with the ground.
    const verifyLocationMatch = () => {
        if (!userLocation || targetBoundary.length === 0 || !preciseEnough()) return;

        const userPoint = turf.point([userLocation.longitude, userLocation.latitude]);
        let nearest = -1;
        let nearestDistance = Infinity;
        targetBoundary.forEach((target, i) => {
            const d = turf.distance(userPoint, turf.point([target.longitude, target.latitude]), { units: 'meters' });
            if (d < nearestDistance) { nearestDistance = d; nearest = i; }
        });

        if (nearest === -1 || nearestDistance > CORNER_RADIUS_M) {
            Alert.alert(
                'Vérification échouée',
                `Le coin le plus proche est à ${Math.round(nearestDistance)} m. Approchez-vous à moins de ${CORNER_RADIUS_M} m d’un repère bleu.`,
            );
            return;
        }

        const next = { ...verifiedCorners, [nearest]: userLocation };
        setVerifiedCorners(next);
        const done = Object.keys(next).length;
        if (done < targetBoundary.length) {
            Alert.alert('Coin vérifié', `Coin ${nearest + 1} confirmé (${done}/${targetBoundary.length}). Rendez-vous au coin suivant.`);
            return;
        }

        const walked = targetBoundary.map((_, i) => next[i]);
        const computedArea = calculateArea(walked);
        if (computedArea === null) {
            Alert.alert('Mesure invalide', 'Les positions relevées ne forment pas une surface. Recommencez la vérification.');
            setVerifiedCorners({});
            return;
        }
        setCoordinates(walked);
        saveMeasurement(false, walked, computedArea);
    };

    const saveMeasurement = async (
        instant = false,
        overrideCoords?: Coordinate[],
        overrideArea?: number | null,
    ) => {
        const coordsToSave = overrideCoords ?? coordinates;
        const areaToSave = overrideArea ?? currentArea;

        if (!instant && (areaToSave === null || coordsToSave.length === 0)) return;
        if (coordsToSave.length === 0) return;

        const user = auth().currentUser;
        if (!user) {
            Alert.alert('Erreur', 'Session expirée. Reconnectez-vous.');
            return;
        }

        setSaving(true);
        try {
            const now = Date.now();
            const measurementData = {
                measuredAt: now,
                areaHectares: areaToSave,
                coordinates: coordsToSave,
                type: mode === 'hybrid' ? 'hybrid-verification' : 'walk-verification',
                // The account is the identity; the name is only for display.
                verifiedBy: user.uid,
                verifiedByName: user.displayName ?? null,
                devicePlatform: 'mobile',
                gpsAccuracyMeters: accuracy !== null ? Math.round(accuracy) : null,
                timestamp: now,
                notes: `${areaToSave?.toFixed(4)} ha vérifiés (mode ${mode})`
            };
            const db = firestore();

            if (taskId) {
                // Construct GeoJSON Polygon
                const turfCoords = coordsToSave.map(c => [c.longitude, c.latitude]);
                // Close ring
                if (turfCoords.length > 0 && (turfCoords[0][0] !== turfCoords[turfCoords.length - 1][0] || turfCoords[0][1] !== turfCoords[turfCoords.length - 1][1])) {
                    turfCoords.push([...turfCoords[0]]);
                }

                // One batch: the task and its measurement record are saved together or not at all.
                const batch = db.batch();
                batch.update(db.collection('tasks').doc(taskId as string), {
                    // 1. Evidence Array
                    evidence: firestore.FieldValue.arrayUnion({
                        type: 'gps_measurement',
                        gpsLocation: {
                            latitude: coordsToSave[0].latitude,
                            longitude: coordsToSave[0].longitude
                        },
                        timestamp: now,
                        capturedBy: user.uid,
                        notes: measurementData.notes,
                    }),
                    // 2. Reality Boundary & GeoJSON (For Web Dashboard Truth Gap)
                    realityBoundary: coordsToSave,
                    calculatedAreaHa: areaToSave,
                    // Stored as a JSON string: Firestore rejects nested arrays, which a
                    // GeoJSON polygon always contains. The dashboard parses it back.
                    geojson: JSON.stringify({
                        type: 'Feature',
                        geometry: {
                            type: 'Polygon',
                            coordinates: [turfCoords]
                        },
                        properties: {
                            areaHa: areaToSave,
                            verifiedAt: new Date(now).toISOString()
                        }
                    }),
                    updatedAt: now,
                });
                batch.set(db.collection('farm_measurements').doc(), {
                    ...measurementData,
                    taskId: taskId,
                    farmId: taskFarmId,
                });
                const outcome = await settleWrite(batch.commit());

                Alert.alert(
                    outcome === 'synced' ? 'Enregistré' : 'Enregistré sur le téléphone',
                    outcome === 'synced'
                        ? `Surface vérifiée : ${areaToSave?.toFixed(4)} ha`
                        : `Surface : ${areaToSave?.toFixed(4)} ha. Pas de réseau : la mesure sera envoyée au retour de la connexion.`,
                );
                router.back();
            } else {
                await settleWrite(db.collection('farm_measurements').add(measurementData));
                Alert.alert('Succès', `Mesure enregistrée : ${areaToSave?.toFixed(4)} ha`);
                setCoordinates([]);
                setCurrentArea(null);
            }
        } catch (error) {
            console.error(error);
            Alert.alert('Erreur', 'Échec de l’enregistrement.');
        } finally {
            setSaving(false);
        }
    };

    if (hasPermission === null) {
        return <View style={styles.center}><ActivityIndicator size="large" /></View>;
    }

    if (hasPermission === false) {
        return <View style={styles.center}><Text>Accès à la position refusé</Text></View>;
    }

    return (
        <View style={styles.container}>
            <View style={styles.modeSelector}>
                <TouchableOpacity onPress={() => setMode('tracking')} style={[styles.modeBtn, mode === 'tracking' && styles.activeMode]}>
                    <Text style={[styles.modeText, mode === 'tracking' && styles.activeModeText]}>Marche</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => setMode('pinning')} style={[styles.modeBtn, mode === 'pinning' && styles.activeMode]}>
                    <Text style={[styles.modeText, mode === 'pinning' && styles.activeModeText]}>Repères</Text>
                </TouchableOpacity>
                {targetBoundary.length > 0 && (
                    <TouchableOpacity onPress={() => setMode('hybrid')} style={[styles.modeBtn, mode === 'hybrid' && styles.activeMode]}>
                        <Text style={[styles.modeText, mode === 'hybrid' && styles.activeModeText]}>Hybride</Text>
                    </TouchableOpacity>
                )}
            </View>

            <MapView
                ref={mapRef}
                style={styles.map}
                provider={PROVIDER_DEFAULT}
                showsUserLocation={true}
                initialRegion={userLocation ? {
                    latitude: userLocation.latitude,
                    longitude: userLocation.longitude,
                    latitudeDelta: 0.005,
                    longitudeDelta: 0.005,
                } : undefined}
            >
                {/* User Path / Pins */}
                {coordinates.length > 0 && (
                    <>
                        <Polyline
                            coordinates={coordinates}
                            strokeColor={palette.black}
                            strokeWidth={3}
                        />
                        {/* Show markers for pins in pinning mode */}
                        {mode === 'pinning' && coordinates.map((c, i) => (
                            <Marker key={i} coordinate={c} title={`Coin ${i + 1}`} />
                        ))}
                    </>
                )}

                {/* Completed Polygon */}
                {!isMeasuring && coordinates.length > 2 && (
                    <Polygon
                        coordinates={coordinates}
                        fillColor="rgba(0, 200, 0, 0.5)"
                        strokeColor="rgba(0, 200, 0, 0.8)"
                        strokeWidth={2}
                    />
                )}

                {/* Ghost Polygon for Hybrid Mode */}
                {mode === 'hybrid' && targetBoundary.length > 0 && (
                    <Polygon
                        coordinates={targetBoundary}
                        fillColor="rgba(0, 0, 255, 0.1)" // Light Blue transparent
                        strokeColor="rgba(0, 0, 255, 0.5)" // Blue dashed
                        strokeWidth={2}
                        lineDashPattern={[5, 5]}
                    />
                )}

                {/* Ghost Pins */}
                {mode === 'hybrid' && targetBoundary.map((c, i) => (
                    <Marker
                        key={`target-${i}-${verifiedCorners[i] ? 'ok' : 'todo'}`}
                        coordinate={c}
                        pinColor={verifiedCorners[i] ? 'green' : 'blue'}
                        title={`Coin cible ${i + 1}${verifiedCorners[i] ? ' — vérifié' : ''}`}
                    />
                ))}
            </MapView>

            <View style={styles.overlay}>
                {mode !== 'hybrid' && (
                    <View style={styles.statsContainer}>
                        <Text style={styles.statsLabel}>Points : {coordinates.length}</Text>
                        {currentArea !== null && (
                            <Text style={styles.areaText}>
                                {currentArea.toFixed(4)} hectares
                            </Text>
                        )}
                    </View>
                )}

                {mode === 'hybrid' && (
                    <View style={styles.statsContainer}>
                        <Text style={styles.statsLabel}>Vérification hybride</Text>
                        <Text style={{ color: colors.textMuted, textAlign: 'center' }}>
                            Rendez-vous à chaque repère bleu et appuyez sur « Je suis ici ».
                            {'\n'}Coins vérifiés : {Object.keys(verifiedCorners).length}/{targetBoundary.length}
                        </Text>
                    </View>
                )}

                {accuracy !== null && (
                    <Text style={{ textAlign: 'center', color: accuracy > MAX_POINT_ACCURACY_M ? colors.danger : colors.textMuted, marginBottom: spacing.sm }}>
                        Précision GPS : ± {Math.round(accuracy)} m{accuracy > MAX_POINT_ACCURACY_M ? ' — trop imprécis pour mesurer' : ''}
                    </Text>
                )}

                <View style={styles.controls}>
                    {/* START / STOP LOGIC */}
                    {mode !== 'hybrid' && !isMeasuring && currentArea === null && (
                        <TouchableOpacity style={[styles.btn, styles.btnStart]} onPress={startMeasuring}>
                            <Text style={styles.btnText}>{mode === 'tracking' ? 'Commencer la marche' : 'Commencer le marquage'}</Text>
                        </TouchableOpacity>
                    )}

                    {/* TRACKING MODE STOP */}
                    {mode === 'tracking' && isMeasuring && (
                        <TouchableOpacity style={[styles.btn, styles.btnStop]} onPress={stopMeasuring}>
                            <Text style={styles.btnText}>Terminer le tour</Text>
                        </TouchableOpacity>
                    )}

                    {/* PINNING MODE CONTROLS */}
                    {mode === 'pinning' && isMeasuring && (
                        <View style={styles.pinControls}>
                            <TouchableOpacity style={[styles.btn, styles.btnSecondary, { flex: 1 }]} onPress={undoLastPin}>
                                <Text style={styles.btnTextSecondary}>Annuler</Text>
                            </TouchableOpacity>
                            <TouchableOpacity style={[styles.btn, styles.btnStart, { flex: 2, marginHorizontal: 5 }]} onPress={dropPin}>
                                <Text style={styles.btnText}>Poser un repère</Text>
                            </TouchableOpacity>
                            <TouchableOpacity style={[styles.btn, styles.btnStop, { flex: 1 }]} onPress={stopMeasuring}>
                                <Text style={styles.btnText}>Terminer</Text>
                            </TouchableOpacity>
                        </View>
                    )}

                    {/* HYBRID MODE CONTROLS */}
                    {mode === 'hybrid' && (
                        <TouchableOpacity style={[styles.btn, styles.btnStart]} onPress={verifyLocationMatch} disabled={saving}>
                            <Text style={styles.btnText}>Je suis ici (Vérifier)</Text>
                        </TouchableOpacity>
                    )}

                    {!isMeasuring && currentArea !== null && (
                        <View style={styles.resultActions}>
                            <TouchableOpacity style={[styles.btn, styles.btnSecondary]} onPress={startMeasuring}>
                                <Text style={styles.btnTextSecondary}>Recommencer</Text>
                            </TouchableOpacity>
                            <TouchableOpacity style={[styles.btn, styles.btnSave]} onPress={() => saveMeasurement(false)} disabled={saving}>
                                <Text style={styles.btnText}>{saving ? 'Enregistrement…' : 'Enregistrer'}</Text>
                            </TouchableOpacity>
                        </View>
                    )}
                </View>

                <TouchableOpacity style={styles.closeBtn} onPress={() => router.back()}>
                    <Ionicons name="close" size={20} color={colors.onDark} />
                </TouchableOpacity>
            </View>
        </View>
    );
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
    },
    center: {
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
    },
    map: {
        width: '100%',
        height: '100%',
    },
    modeSelector: {
        position: 'absolute',
        top: 50,
        left: 20,
        right: 20,
        flexDirection: 'row',
        backgroundColor: colors.surface,
        borderRadius: radius.full,
        padding: spacing.xs,
        zIndex: 10,
        elevation: 5,
        shadowColor: palette.black,
        shadowOpacity: 0.1,
        shadowOffset: { width: 0, height: 2 }
    },
    modeBtn: {
        flex: 1,
        paddingVertical: spacing.sm,
        alignItems: 'center',
        borderRadius: radius.full,
    },
    activeMode: {
        backgroundColor: colors.primary,
    },
    modeText: {
        fontWeight: 'bold',
        color: colors.textMuted,
    },
    activeModeText: {
        color: colors.onPrimary,
    },
    overlay: {
        position: 'absolute',
        bottom: 30,
        left: 20,
        right: 20,
        backgroundColor: colors.surface,
        borderRadius: radius.lg,
        padding: spacing.xl,
        shadowColor: palette.black,
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.25,
        shadowRadius: 3.84,
        elevation: 5,
    },
    statsContainer: {
        marginBottom: spacing.lg,
        alignItems: 'center',
    },
    statsLabel: {
        fontSize: typeScale.label,
        color: colors.textMuted,
    },
    areaText: {
        fontSize: typeScale.title,
        fontWeight: 'bold',
        color: colors.primary,
        marginTop: spacing.xs,
    },
    controls: {
        alignItems: 'center',
    },
    pinControls: {
        flexDirection: 'row',
        width: '100%',
        justifyContent: 'space-between',
    },
    btn: {
        paddingVertical: spacing.lg,
        paddingHorizontal: spacing.xl,
        borderRadius: radius.full,
        width: '100%',
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: MIN_TOUCH_TARGET,
    },
    btnStart: {
        backgroundColor: colors.info,
    },
    btnStop: {
        backgroundColor: colors.danger,
    },
    btnSave: {
        backgroundColor: colors.primary,
        flex: 1,
        marginLeft: 10,
    },
    btnSecondary: {
        backgroundColor: colors.surfaceMuted,
        flex: 1,
        marginRight: 10,
    },
    resultActions: {
        flexDirection: 'row',
        width: '100%',
        justifyContent: 'space-between',
    },
    btnText: {
        color: colors.onDark,
        fontSize: typeScale.body,
        fontWeight: 'bold',
    },
    btnTextSecondary: {
        color: colors.text,
        fontSize: typeScale.body,
        fontWeight: 'bold',
    },
    closeBtn: {
        position: 'absolute',
        top: -50,
        right: 0,
        backgroundColor: 'rgba(0,0,0,0.5)',
        width: 36,
        height: 36,
        borderRadius: radius.full,
        justifyContent: 'center',
        alignItems: 'center',
    }
});
