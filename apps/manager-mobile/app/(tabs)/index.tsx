import React, { useEffect, useState } from 'react';
import {
  StyleSheet,
  View,
  Text,
  FlatList,
  TouchableOpacity,
  ActivityIndicator,
  StatusBar,
  Platform,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import firestore from '@react-native-firebase/firestore';
import auth from '@react-native-firebase/auth';
import NetInfo from '@react-native-community/netinfo';
import { Ionicons } from '@expo/vector-icons';

import { Task, formatMoney, getRegion, isOverdue, formatDateShort, CurrencyCode } from '@diaspora-trust/core-logic';
import { colors, palette, spacing, radius, typeScale, MIN_TOUCH_TARGET, t } from '@diaspora-trust/shared-ui';
import { StatusBadge } from '@diaspora-trust/shared-ui/src/components/StatusBadge';
import { mediaQueue, isStuck } from '../../services/MediaQueueService';
// Importing it also starts the replay of material events recorded offline.
import MaterialEventQueue from '../../services/MaterialEventQueue';

export default function HomeScreen() {
  const router = useRouter();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(true);
  // null until the profile loads, so the right query runs once instead of twice.
  const [userRole, setUserRole] = useState<string | null>(null);
  const [isConnected, setIsConnected] = useState(true);
  const [pendingCount, setPendingCount] = useState(0);
  const [stuckCount, setStuckCount] = useState(0);
  const [loadError, setLoadError] = useState(false);

  const currentUser = auth().currentUser;
  const userId = currentUser?.uid;

  // Network status for the offline banner
  useEffect(() => {
    const unsub = NetInfo.addEventListener((state) => {
      setIsConnected(state.isConnected !== false);
    });
    return () => unsub();
  }, []);

  // Pending media uploads (outbox)
  useEffect(() => {
    let mediaCount = 0;
    let materialCount = 0;
    const publish = () => setPendingCount(mediaCount + materialCount);
    const refreshMaterials = () =>
      MaterialEventQueue.pendingCount().then((n) => { materialCount = n; publish(); }).catch(() => {});
    const unsub = mediaQueue.subscribe((queue) => {
      mediaCount = queue.filter((j) => j.status !== 'completed').length;
      setStuckCount(queue.filter(isStuck).length);
      publish();
    });
    // Material events have no change feed: re-count on a slow timer.
    refreshMaterials();
    const timer = setInterval(refreshMaterials, 15000);
    return () => { unsub(); clearInterval(timer); };
  }, []);

  // Fetch user role
  useEffect(() => {
    if (!userId) return;
    const unsub = firestore()
      .collection('users')
      .doc(userId)
      .onSnapshot((snap) => {
        setUserRole((snap.exists() && snap.data()?.role) || 'operator');
      }, () => setUserRole('operator'));
    return () => unsub();
  }, [userId]);

  useEffect(() => {
    if (!userId) {
      setLoading(false);
      return;
    }
    if (!userRole) return; // wait for the profile

    const toTasks = (docs: { id: string; data: () => any }[]) =>
      docs.map((doc) => ({ id: doc.id, ...doc.data() })) as Task[];
    const onError = (error: unknown) => {
      console.error('Erreur de chargement des tâches :', error);
      setLoadError(true);
      setLoading(false);
    };

    // Operator: the tasks assigned to them. Admin: everything.
    if (userRole !== 'funder') {
      const q = userRole === 'admin'
        ? firestore().collection('tasks')
        : firestore().collection('tasks').where('assignedTo', '==', userId);
      return q.onSnapshot((snapshot) => {
        if (snapshot) setTasks(toTasks(snapshot.docs));
        setLoadError(false);
        setLoading(false);
      }, onError);
    }

    // Investor: only the tasks of the farms they own (same rule as the web dashboard).
    let unsubTasks: (() => void) | null = null;
    const unsubFarms = firestore().collection('farms').where('ownerId', '==', userId).onSnapshot((farmSnap) => {
      unsubTasks?.();
      unsubTasks = null;
      const farmIds = (farmSnap?.docs ?? []).map((d) => d.id).slice(0, 30); // Firestore 'in' limit
      if (farmIds.length === 0) {
        setTasks([]);
        setLoading(false);
        return;
      }
      unsubTasks = firestore().collection('tasks').where('farmId', 'in', farmIds).onSnapshot((snapshot) => {
        if (snapshot) setTasks(toTasks(snapshot.docs));
        setLoadError(false);
        setLoading(false);
      }, onError);
    }, onError);
    return () => { unsubFarms(); unsubTasks?.(); };
  }, [userId, userRole]);

  // What needs the user's attention first, then the nearest deadline.
  const sortedTasks = React.useMemo(() => {
    const isReviewer = userRole === 'admin' || userRole === 'funder';
    const rank = (task: Task) => {
      const actionable = isReviewer
        ? task.status === 'in_review'
        : task.status === 'rejected' || task.status === 'pending';
      if (actionable) return task.status === 'rejected' ? 0 : 1;
      return task.status === 'completed' ? 3 : 2;
    };
    return [...tasks].sort((a, b) =>
      rank(a) - rank(b) || (Number(a.dueDate) || Infinity) - (Number(b.dueDate) || Infinity));
  }, [tasks, userRole]);

  const renderTaskItem = ({ item }: { item: Task }) => {
    const overdue = item.status !== 'completed' && !!item.dueDate && isOverdue(item.dueDate);
    const currency = ((item.payoutCurrency as CurrencyCode) ?? getRegion(undefined).currency);

    return (
      <TouchableOpacity
        style={[styles.taskCard, overdue && styles.taskCardOverdue]}
        onPress={() => router.push({ pathname: '/task/[id]', params: { id: item.id } })}
      >
        <View style={styles.taskHeader}>
          <Text style={styles.taskTitle}>{item.title}</Text>
          <StatusBadge status={item.status} />
        </View>

        <Text style={styles.taskDesc} numberOfLines={2}>
          {item.description}
        </Text>

        <View style={styles.taskFooter}>
          <View style={styles.rewardContainer}>
            <Ionicons name="cash-outline" size={16} color={colors.primary} />
            <Text style={styles.rewardText}>{formatMoney(item.payoutAmount, currency)}</Text>
          </View>
          {overdue ? (
            <View style={styles.overdueChip}>
              <Ionicons name="alert-circle" size={14} color={colors.danger} />
              <Text style={styles.overdueText}>{t('task.overdue')}</Text>
            </View>
          ) : (
            <Text style={styles.dateText}>
              {t('task.due')} : {item.dueDate ? formatDateShort(item.dueDate) : '—'}
            </Text>
          )}
        </View>
      </TouchableOpacity>
    );
  };

  const showSyncBanner = !isConnected || pendingCount > 0;
  const pendingLabel = stuckCount > 0
    ? `${stuckCount} preuve(s) non envoyée(s) — ouvrez la tâche pour réessayer`
    : t('common.pendingSync', undefined, { count: pendingCount });

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.headerContainer}>
        <Text style={styles.headerGreeting}>
          Bonjour{currentUser?.displayName ? `, ${currentUser.displayName}` : ''}
        </Text>
        <Text style={styles.headerTitle}>
          {userRole === 'admin' || userRole === 'funder' ? 'Toutes les tâches' : t('task.myTasks')}
        </Text>
      </View>

      {showSyncBanner && (
        <View style={[styles.syncBanner, !isConnected ? styles.syncBannerOffline : styles.syncBannerPending]}>
          <Ionicons
            name={!isConnected ? 'cloud-offline' : 'cloud-upload'}
            size={18}
            color={!isConnected ? colors.danger : colors.warning}
          />
          <Text style={[styles.syncBannerText, { color: !isConnected ? colors.danger : palette.amber700 }]}>
            {!isConnected
              ? (pendingCount > 0 ? `${t('common.offline')} — ${pendingLabel}` : t('common.offline'))
              : pendingLabel}
          </Text>
        </View>
      )}

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      ) : tasks.length === 0 ? (
        <View style={styles.center}>
          <Ionicons name={loadError ? 'alert-circle-outline' : 'leaf-outline'} size={64} color={colors.textFaint} />
          <Text style={styles.emptyText}>
            {loadError ? 'Impossible de charger les tâches. Vérifiez votre connexion.' : t('task.noTasks')}
          </Text>
        </View>
      ) : (
        <FlatList
          data={sortedTasks}
          renderItem={renderTaskItem}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
    paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight : 0,
  },
  headerContainer: {
    padding: spacing.xl,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  headerGreeting: {
    fontSize: typeScale.body,
    color: colors.textMuted,
  },
  headerTitle: {
    fontSize: typeScale.display,
    fontWeight: 'bold',
    color: colors.text,
    marginTop: spacing.xs,
  },
  syncBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  syncBannerOffline: {
    backgroundColor: palette.red100,
  },
  syncBannerPending: {
    backgroundColor: palette.amber100,
  },
  syncBannerText: {
    flex: 1,
    fontSize: typeScale.label,
    fontWeight: '600',
  },
  center: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.xl,
  },
  listContent: {
    padding: spacing.lg,
  },
  taskCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.lg,
    marginBottom: spacing.lg,
    minHeight: MIN_TOUCH_TARGET,
  },
  taskCardOverdue: {
    borderColor: colors.danger,
    borderWidth: 2,
  },
  taskHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: spacing.sm,
    marginBottom: spacing.sm,
  },
  taskTitle: {
    fontSize: typeScale.heading,
    fontWeight: 'bold',
    color: colors.text,
    flex: 1,
  },
  taskDesc: {
    color: colors.textMuted,
    fontSize: typeScale.label,
    marginBottom: spacing.md,
    lineHeight: 20,
  },
  taskFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderTopWidth: 1,
    borderTopColor: colors.surfaceMuted,
    paddingTop: spacing.md,
  },
  rewardContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  rewardText: {
    fontWeight: 'bold',
    color: colors.primary,
    fontSize: typeScale.body,
  },
  dateText: {
    fontSize: typeScale.caption,
    color: colors.textFaint,
  },
  overdueChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  overdueText: {
    fontSize: typeScale.caption,
    fontWeight: 'bold',
    color: colors.danger,
  },
  emptyText: {
    marginTop: spacing.md,
    fontSize: typeScale.body,
    color: colors.textFaint,
  },
});
