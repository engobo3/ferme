import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, ActivityIndicator, Alert } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import firestore from '@react-native-firebase/firestore';
import functions from '@react-native-firebase/functions';
import auth from '@react-native-firebase/auth';
import { Ionicons } from '@expo/vector-icons';

import { Task, formatMoney, getRegion, isOverdue, formatDateFR, CurrencyCode, isWorkerOnSite } from '@diaspora-trust/core-logic';
import { colors, palette, spacing, radius, typeScale, MIN_TOUCH_TARGET, t } from '@diaspora-trust/shared-ui';
import { StatusBadge } from '@diaspora-trust/shared-ui/src/components/StatusBadge';
import { mediaQueue, MediaJob, isStuck } from '../../services/MediaQueueService';
import { settleWrite } from '../../services/firestoreWrite';
import { getEvidenceLocation, MAX_ACCEPTABLE_ACCURACY_M } from '../../services/location';
import { ClockInButton } from '../../features/clock-in/components/ClockInButton';

export default function TaskDetailScreen() {
    const { id } = useLocalSearchParams();
    const router = useRouter();
    const [task, setTask] = useState<Task | null>(null);
    const [loading, setLoading] = useState(true);
    const [submitting, setSubmitting] = useState(false);
    const [localJobs, setLocalJobs] = useState<MediaJob[]>([]);
    // Unknown until the profile loads, so nobody is shown another role's buttons meanwhile.
    const [userRole, setUserRole] = useState<string | null>(null);
    const [farmBoundary, setFarmBoundary] = useState<{ latitude: number; longitude: number }[]>([]);
    const [clockingIn, setClockingIn] = useState(false);
    const [clockInNote, setClockInNote] = useState<{ text: string; isError: boolean } | null>(null);
    const [clockedInToday, setClockedInToday] = useState(false);

    // Geofenced clock-in: the task's own boundary, else the farm's.
    const siteBoundary = (task?.targetBoundary?.length ?? 0) >= 3 ? task!.targetBoundary! : farmBoundary;
    const farmId = task?.farmId;
    useEffect(() => {
        if (!farmId) return;
        let cancelled = false;
        firestore().collection('farms').doc(farmId).get()
            .then((snap) => {
                const boundary = snap.data()?.boundary;
                if (!cancelled && Array.isArray(boundary) && boundary.length >= 3) setFarmBoundary(boundary);
            })
            .catch(() => {});
        return () => { cancelled = true; };
    }, [farmId]);

    // Fetch real role from Firestore user doc
    useEffect(() => {
        const currentUser = auth().currentUser;
        if (!currentUser) return;
        const unsubRole = firestore()
            .collection('users')
            .doc(currentUser.uid)
            .onSnapshot((snap) => {
                if (snap.exists()) {
                    const role = snap.data()?.role;
                    setUserRole(role === 'admin' ? 'funder' : (role || 'operator'));
                } else {
                    setUserRole('operator');
                }
            });
        return () => unsubRole();
    }, []);

    useEffect(() => {
        if (!id) return;

        // 1. Local Queue Subscription
        const unsubscribeQueue = mediaQueue.subscribe((queue) => {
            const relevant = queue.filter(j => j.firestoreId === (id as string));
            setLocalJobs(relevant);
        });

        // 2. Real-time Firestore listener
        const unsubscribeFirestore = firestore()
            .collection('tasks')
            .doc(id as string)
            .onSnapshot(
                (doc) => {
                    if (doc.exists()) {
                        setTask({ id: doc.id, ...doc.data() } as Task);
                    } else {
                        Alert.alert(t('common.error'), 'Tâche introuvable');
                        router.back();
                    }
                    setLoading(false);
                },
                (err) => {
                    console.error(err);
                    Alert.alert(t('common.error'), 'Échec du chargement de la tâche');
                    setLoading(false);
                }
            );

        return () => {
            unsubscribeQueue();
            unsubscribeFirestore();
        };
    }, [id, router]);

    const submitTask = async () => {
        if (!task) return;

        // Evidence still on the phone has not reached the investor: submitting now
        // would send the task to review with nothing (or only part) to look at.
        const waiting = localJobs.filter(j => j.status !== 'completed');
        if (waiting.length > 0) {
            Alert.alert(
                'Preuves en attente d’envoi',
                waiting.some(isStuck)
                    ? 'Certaines preuves n’ont pas pu être envoyées. Appuyez sur « Réessayer » ou reprenez-les avant de soumettre.'
                    : `${waiting.length} preuve(s) attendent encore le réseau. Soumettez la tâche une fois l’envoi terminé.`,
            );
            return;
        }
        if ((!task.evidence || task.evidence.length === 0)) {
            Alert.alert('Preuve manquante', 'Ajoutez au moins une photo ou une mesure avant de soumettre.');
            return;
        }

        setSubmitting(true);
        try {
            const outcome = await settleWrite(firestore().collection('tasks').doc(task.id).update({
                status: 'in_review',
                submittedAt: Date.now(),
                // Same type as every other writer (milliseconds), so sorting stays consistent.
                updatedAt: Date.now(),
            }));
            Alert.alert(
                outcome === 'synced' ? 'Succès' : 'Enregistré sur le téléphone',
                outcome === 'synced'
                    ? 'Tâche soumise pour validation !'
                    : 'Pas de réseau : la tâche sera soumise automatiquement au retour de la connexion.',
            );
            router.back();
        } catch (error) {
            console.error(error);
            Alert.alert(t('common.error'), 'Échec de l’envoi de la tâche');
        } finally {
            setSubmitting(false);
        }
    };

    const approveAndPay = async () => {
        if (!task) return;
        setSubmitting(true);
        try {
            const fn = functions().httpsCallable('approveAndPayTask');
            const result = await fn({ taskId: task.id });

            const data = (result.data ?? {}) as {
                success?: boolean; pending?: boolean; simulated?: boolean; payoutId?: string | null; message?: string;
            };
            if (data.success !== true) {
                // The function reports an unconfirmed payout without throwing.
                Alert.alert(
                    data.pending ? 'Paiement non confirmé' : 'Échec du paiement',
                    data.pending
                        ? 'Le prestataire n’a pas confirmé l’envoi. Le paiement est en attente de vérification : ne payez pas une seconde fois.'
                        : (data.message || 'Erreur inconnue'),
                );
            } else if (!data.payoutId) {
                Alert.alert('Tâche approuvée', 'Aucun paiement n’était prévu pour cette tâche.');
            } else if (data.simulated) {
                Alert.alert('Tâche approuvée', 'Paiement simulé : aucun prestataire de paiement n’est configuré, aucun argent n’a été envoyé.');
            } else {
                Alert.alert('Succès', `Paiement envoyé. Réf : ${data.payoutId}`);
            }
        } catch (error: any) {
            console.error(error);
            Alert.alert('Échec du paiement', error.message || 'Erreur inconnue');
        } finally {
            setSubmitting(false);
        }
    };

    const generateDeed = async () => {
        if (!task) return;
        setSubmitting(true);
        try {
            const fn = functions().httpsCallable('generateDigitalDeed');
            const result = await fn({ taskId: task.id });
            // The function returns the GeoJSON FeatureCollection itself.
            const props = (result.data as any)?.features?.[0]?.properties;
            if (!props) throw new Error('Réponse inattendue du serveur.');
            const area = typeof props.calculatedAreaHa === 'number' ? `${props.calculatedAreaHa.toFixed(4)} ha` : '—';
            Alert.alert(
                'Relevé pré-cadastral généré',
                `Tâche : ${task.title}\nSurface mesurée : ${area}\n\nCe document est une revendication pré-cadastrale, pas un titre foncier. Il se télécharge depuis l’espace investisseur.`
            );
        } catch (error: any) {
            console.error(error);
            Alert.alert(t('common.error'), error.message);
        } finally {
            setSubmitting(false);
        }
    };

    // One press = one fresh position check + the record. A position checked
    // earlier proves nothing about where the worker is now.
    const handleClockIn = async () => {
        if (!task || clockingIn) return;
        const uid = auth().currentUser?.uid;
        if (!uid) return;
        setClockingIn(true);
        setClockInNote(null);
        try {
            const here = await getEvidenceLocation();
            if (!here) {
                setClockInNote({ text: 'Position introuvable. Activez le GPS, autorisez la localisation et réessayez.', isError: true });
                return;
            }
            if (here.mocked) {
                setClockInNote({ text: 'Position simulée détectée. Désactivez les applications de fausse position.', isError: true });
                return;
            }
            if (here.accuracy !== null && here.accuracy > MAX_ACCEPTABLE_ACCURACY_M) {
                setClockInNote({ text: `Signal GPS trop imprécis (± ${here.accuracy} m). Placez-vous à découvert et réessayez.`, isError: true });
                return;
            }
            const check = isWorkerOnSite(here, siteBoundary, 50);
            if (!check.onSite) {
                const distance = Math.round(check.nearestBoundaryDistance ?? 0);
                setClockInNote({ text: `Vous êtes à environ ${distance} m du site. Le pointage se fait sur place.`, isError: true });
                return;
            }
            const outcome = await settleWrite(firestore().collection('clock_ins').add({
                taskId: task.id,
                farmId: task.farmId ?? null,
                userId: uid,
                location: { latitude: here.latitude, longitude: here.longitude },
                accuracyMeters: here.accuracy,
                // Time on the phone when the worker pressed the button (kept even offline).
                deviceTime: Date.now(),
                clockedInAt: firestore.FieldValue.serverTimestamp(),
            }));
            setClockedInToday(true);
            setClockInNote({
                text: outcome === 'synced'
                    ? 'Pointage enregistré : présence sur site confirmée.'
                    : 'Pointage enregistré sur le téléphone ; il sera envoyé au retour du réseau.',
                isError: false,
            });
        } catch (error) {
            console.error(error);
            setClockInNote({ text: 'Échec de l’enregistrement du pointage.', isError: true });
        } finally {
            setClockingIn(false);
        }
    };

    if (loading) {
        return <View style={styles.center}><ActivityIndicator size="large" color={colors.primary} /></View>;
    }

    if (!task) {
        return <View style={styles.center}><Text style={styles.emptyText}>Tâche introuvable</Text></View>;
    }

    const currency = ((task.payoutCurrency as CurrencyCode) ?? getRegion(undefined).currency);
    const overdue = task.status !== 'completed' && !!task.dueDate && isOverdue(task.dueDate);
    // A rejected task goes back to the operator: same tools as a new one.
    const canWork = task.status === 'pending' || task.status === 'rejected';
    const stuckJobs = localJobs.filter(isStuck);
    // A deed needs a walked boundary; without one the server can only refuse.
    const hasMeasurement = !!task.geojson || (task.realityBoundary?.length ?? 0) >= 3;
    const rejectionReason = (task as any).rejectionReason || (task as any).lastPayoutError;

    return (
        <ScrollView style={styles.container}>
            <View style={styles.header}>
                <Text style={styles.title}>{task.title}</Text>
                <Text style={styles.reward}>{formatMoney(task.payoutAmount, currency)}</Text>
                <StatusBadge status={task.status} size="lg" />
                {task.dueDate ? (
                    <Text style={[styles.dueDate, overdue && styles.dueDateOverdue]}>
                        {t('task.due')} : {formatDateFR(task.dueDate)}{overdue ? ` — ${t('task.overdue')}` : ''}
                    </Text>
                ) : null}
                {task.isPaid && (task as any).payoutStatus !== 'unconfirmed' && <Text style={styles.paidText}>Payé ✅</Text>}
                {(task as any).payoutStatus === 'unconfirmed' && (
                    <Text style={styles.geofenceError}>Paiement en cours de vérification</Text>
                )}
                {task.status === 'rejected' && (
                    <Text style={styles.geofenceError}>
                        Tâche refusée{typeof rejectionReason === 'string' && rejectionReason ? ` : ${rejectionReason}` : ''}. Complétez les preuves puis soumettez à nouveau.
                    </Text>
                )}
            </View>

            <View style={styles.section}>
                <Text style={styles.sectionTitle}>Instructions</Text>
                <Text style={styles.description}>{task.description}</Text>
            </View>

            {/* GEOFENCED CLOCK-IN — only when the task has a site boundary */}
            {userRole === 'operator' && siteBoundary.length >= 3 && canWork && (
                <View style={styles.section}>
                    <Text style={styles.sectionTitle}>Pointage sur site</Text>
                    <ClockInButton isOnSite={clockedInToday} isChecking={clockingIn} onPress={handleClockIn} />
                    {clockInNote ? (
                        <Text style={clockInNote.isError ? styles.geofenceError : styles.geofenceHint}>{clockInNote.text}</Text>
                    ) : (
                        <Text style={styles.geofenceHint}>Appuyez une fois sur le site : votre position est vérifiée puis enregistrée.</Text>
                    )}
                </View>
            )}

            <View style={styles.section}>
                <Text style={styles.sectionTitle}>{t('task.evidence')}</Text>

                {/* OPERATOR ACTIONS */}
                {userRole === 'operator' && canWork && (
                    <View style={styles.actionRow}>
                        <TouchableOpacity
                            style={styles.actionBtn}
                            onPress={() => router.push({ pathname: '/walk-measure', params: { taskId: task.id } })}
                        >
                            <Ionicons name="footsteps" size={20} color={colors.onPrimary} />
                            <Text style={styles.actionBtnText}>Terrain</Text>
                        </TouchableOpacity>

                        <TouchableOpacity
                            style={[styles.actionBtn, { backgroundColor: colors.warning }]}
                            onPress={() => router.push({ pathname: '/crop-scan', params: { taskId: task.id } })}
                        >
                            <Ionicons name="camera" size={20} color={colors.onDark} />
                            <Text style={styles.actionBtnText}>Cultures</Text>
                        </TouchableOpacity>

                        <TouchableOpacity
                            style={[styles.actionBtn, { backgroundColor: colors.danger }]}
                            onPress={() => router.push({ pathname: '/record-witness', params: { taskId: task.id } })}
                        >
                            <Ionicons name="videocam" size={20} color={colors.onDark} />
                            <Text style={styles.actionBtnText}>Témoin</Text>
                        </TouchableOpacity>
                    </View>
                )}

                {/* Evidence List */}
                <View style={styles.evidenceList}>
                    {/* 1. Offline/Queued Items */}
                    {localJobs.map((job) => (
                        <View key={job.id} style={styles.evidenceItem}>
                            <View style={styles.evidenceRow}>
                                {job.status === 'uploading' ? (
                                    <ActivityIndicator size="small" color={colors.info} />
                                ) : isStuck(job) ? (
                                    <Ionicons name="alert-circle" size={20} color={colors.danger} />
                                ) : (
                                    <Ionicons name="cloud-offline" size={20} color={colors.textFaint} />
                                )}
                                <View>
                                    <Text style={styles.evidenceText}>
                                        {job.metadata?.type === 'video_witness' ? 'Vidéo témoin' : 'Photo de culture'}
                                    </Text>
                                    <Text style={styles.evidenceSubText}>
                                        {job.status === 'uploading'
                                            ? 'Envoi en cours…'
                                            : isStuck(job)
                                                ? (job.lastError || 'Envoi impossible.')
                                                : t('task.evidenceQueued')}
                                    </Text>
                                </View>
                            </View>
                            <Ionicons name="time" size={16} color={colors.textFaint} />
                        </View>
                    ))}

                    {stuckJobs.length > 0 && (
                        <TouchableOpacity style={styles.actionBtn} onPress={() => mediaQueue.retryFailed(task.id)}>
                            <Ionicons name="refresh" size={20} color={colors.onPrimary} />
                            <Text style={styles.actionBtnText}>Réessayer l’envoi</Text>
                        </TouchableOpacity>
                    )}

                    {/* 2. Synced/Online Items */}
                    {task.evidence?.map((item, index) => (
                        <View key={index} style={styles.evidenceItem}>
                            {item.videoUrl || item.type === 'video_witness' ? (
                                <View style={styles.evidenceRow}>
                                    <Ionicons name="videocam" size={20} color={colors.danger} />
                                    <Text style={styles.evidenceText}>Témoin : {item.witnessName || item.notes || 'Vidéo'}</Text>
                                </View>
                            ) : item.photoUrl || item.url ? (
                                <View style={styles.evidenceRow}>
                                    <Ionicons name="image" size={20} color={colors.textMuted} />
                                    <Text style={styles.evidenceText}>{item.notes || 'Photo (preuve)'}</Text>
                                </View>
                            ) : item.gpsLocation ? (
                                <View style={styles.evidenceRow}>
                                    <Ionicons name="map" size={20} color={colors.primary} />
                                    <Text style={styles.evidenceText}>Terrain vérifié : {item.notes}</Text>
                                </View>
                            ) : null}
                            <Text style={styles.timestamp}>{item.timestamp ? new Date(item.timestamp).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : ''}</Text>
                        </View>
                    ))}
                    {(!task.evidence || task.evidence.length === 0) && localJobs.length === 0 && (
                        <Text style={styles.emptyText}>Aucune preuve pour le moment.</Text>
                    )}
                </View>
            </View>

            {/* OPERATOR SUBMIT */}
            {userRole === 'operator' && canWork && (
                <TouchableOpacity
                    style={[styles.submitBtn, submitting && styles.disabledBtn]}
                    onPress={submitTask}
                    disabled={submitting}
                >
                    <Text style={styles.submitBtnText}>{submitting ? 'Envoi…' : t('task.submitReview')}</Text>
                </TouchableOpacity>
            )}

            {/* FUNDER APPROVE */}
            {userRole === 'funder' && task.status === 'in_review' && (
                <View>
                    <Text style={styles.reviewNote}>Vérifiez les preuves ci-dessus. Si tout est correct, libérez les fonds.</Text>
                    <TouchableOpacity
                        style={[styles.submitBtn, styles.approveBtn, submitting && styles.disabledBtn]}
                        onPress={approveAndPay}
                        disabled={submitting}
                    >
                        <Text style={styles.submitBtnText}>{submitting ? 'Traitement…' : t('task.approvePay')}</Text>
                    </TouchableOpacity>
                </View>
            )}

            {/* COMPLETED ACTIONS */}
            {task.status === 'completed' && hasMeasurement && (
                <TouchableOpacity
                    style={[styles.submitBtn, { backgroundColor: colors.textMuted }]}
                    onPress={generateDeed}
                    disabled={submitting}
                >
                    <Text style={styles.submitBtnText}>{submitting ? 'Génération…' : t('task.downloadDeed')}</Text>
                </TouchableOpacity>
            )}

        </ScrollView>
    );
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
        backgroundColor: colors.surface,
    },
    center: {
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
        backgroundColor: colors.surface,
    },
    header: {
        padding: spacing.xl,
        borderBottomWidth: 1,
        borderBottomColor: colors.border,
        alignItems: 'center',
        gap: spacing.xs,
    },
    title: {
        fontSize: typeScale.title,
        fontWeight: 'bold',
        color: colors.text,
        textAlign: 'center',
    },
    reward: {
        fontSize: typeScale.display,
        fontWeight: 'bold',
        color: colors.primary,
    },
    dueDate: {
        fontSize: typeScale.label,
        color: colors.textMuted,
        marginTop: spacing.xs,
    },
    dueDateOverdue: {
        color: colors.danger,
        fontWeight: '700',
    },
    paidText: {
        color: colors.success,
        fontWeight: 'bold',
        marginTop: spacing.xs,
    },
    section: {
        padding: spacing.xl,
        borderBottomWidth: 1,
        borderBottomColor: colors.surfaceMuted,
    },
    sectionTitle: {
        fontSize: typeScale.heading,
        fontWeight: 'bold',
        marginBottom: spacing.md,
        color: colors.text,
    },
    description: {
        fontSize: typeScale.body,
        color: colors.textMuted,
        lineHeight: 24,
    },
    geofenceHint: {
        marginTop: spacing.sm,
        fontSize: typeScale.caption,
        color: colors.textMuted,
        textAlign: 'center',
    },
    geofenceError: {
        marginTop: spacing.sm,
        fontSize: typeScale.caption,
        color: colors.danger,
        textAlign: 'center',
    },
    actionRow: {
        flexDirection: 'row',
        justifyContent: 'space-around',
        gap: spacing.sm,
        marginBottom: spacing.xl,
    },
    actionBtn: {
        flex: 1,
        backgroundColor: colors.primary,
        paddingVertical: spacing.md,
        paddingHorizontal: spacing.sm,
        borderRadius: radius.sm,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: spacing.sm,
        minHeight: MIN_TOUCH_TARGET,
    },
    actionBtnText: {
        color: colors.onPrimary,
        fontWeight: 'bold',
    },
    evidenceList: {
        backgroundColor: colors.background,
        borderRadius: radius.sm,
        padding: spacing.md,
    },
    evidenceItem: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        paddingVertical: spacing.sm,
        borderBottomWidth: 1,
        borderBottomColor: colors.border,
    },
    evidenceRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.md,
        flexShrink: 1,
    },
    evidenceText: {
        fontSize: typeScale.label,
        color: colors.text,
    },
    evidenceSubText: {
        fontSize: typeScale.caption,
        color: colors.textMuted,
    },
    timestamp: {
        fontSize: typeScale.caption,
        color: colors.textFaint,
    },
    emptyText: {
        fontStyle: 'italic',
        color: colors.textFaint,
        textAlign: 'center',
        padding: spacing.md,
    },
    submitBtn: {
        margin: spacing.xl,
        backgroundColor: colors.primary,
        padding: spacing.lg,
        borderRadius: radius.md,
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: MIN_TOUCH_TARGET + spacing.sm,
        elevation: 3,
        shadowColor: palette.black,
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.2,
        shadowRadius: 3,
    },
    approveBtn: {
        backgroundColor: colors.construction,
    },
    reviewNote: {
        textAlign: 'center',
        color: colors.textMuted,
        marginTop: spacing.md,
        fontStyle: 'italic',
    },
    disabledBtn: {
        backgroundColor: colors.textFaint,
    },
    submitBtnText: {
        color: colors.onPrimary,
        fontSize: typeScale.body,
        fontWeight: 'bold',
    },
});
