import * as functions from "firebase-functions";
import * as admin from "firebase-admin";

/**
 * Daily scheduled function to generate farm tasks based on livestock cycles.
 * Runs every day at 6 AM Africa/Lagos time.
 */
export const dailyFarmTaskScheduler = functions.pubsub
    .schedule("0 6 * * *")
    .timeZone("Africa/Lagos")
    .onRun(async () => {
        const db = admin.firestore();
        const now = Date.now();

        // Find active poultry batches and generate weekly tasks
        const batchesSnap = await db.collection("poultry_batches")
            .where("status", "==", "active")
            .get();

        for (const doc of batchesSnap.docs) {
            const batch = doc.data();
            // Handle both Firestore Timestamp and epoch number
            const startMs = typeof batch.startDate === 'number' ? batch.startDate : batch.startDate?.toMillis?.() ?? batch.startDate;
            if (typeof startMs !== 'number' || !Number.isFinite(startMs)) {
                console.error(`[Scheduler] Batch ${doc.id} has no valid startDate; skipping.`);
                continue;
            }
            // Count calendar days in local time (UTC+1 for both Kinshasa and Cotonou) so a
            // batch started a few seconds before or after 06:00 cannot skip a weekly task.
            const DAY_MS = 1000 * 60 * 60 * 24;
            const localDay = (ms: number) => Math.floor((ms + 60 * 60 * 1000) / DAY_MS);
            const daysSinceStart = Math.max(0, localDay(now) - localDay(startMs));
            const currentWeek = Math.min(Math.floor(daysSinceStart / 7) + 1, 6);

            // Generate weekly weigh-in task on day 1 of each week
            if (daysSinceStart % 7 === 0 && currentWeek <= 6) {
                const taskTitle = `Pesée hebdomadaire — Semaine ${currentWeek}`;
                // De-duplicate per batch, not per farm: every 6-week cycle reuses the same
                // "Semaine N" titles, so a farm-wide check would block all later batches.
                // The task id is deterministic, which also makes a re-run idempotent.
                const taskRef = db.collection("tasks").doc(`weighin_${doc.id}_w${currentWeek}`);
                const existingTask = await taskRef.get();

                if (!existingTask.exists) {
                    try {
                        let assignedTo = batch.managerId || "";
                        if (!assignedTo && batch.farmId) {
                            const farmDoc = await db.collection("farms").doc(batch.farmId).get();
                            assignedTo = farmDoc.data()?.managerId || "";
                        }
                        if (!assignedTo) {
                            // An unassigned task can never be submitted or approved.
                            console.error(`[Scheduler] Batch ${doc.id} has no manager; weekly task not created.`);
                            continue;
                        }

                        await taskRef.set({
                            farmId: batch.farmId,
                            batchId: doc.id,
                            assignedTo,
                            title: taskTitle,
                            description: `Enregistrer le poids moyen, l'aliment consommé, la consommation d'eau et la mortalité pour la semaine ${currentWeek}.`,
                            dueDate: now + 2 * 24 * 60 * 60 * 1000, // 2 days to complete
                            status: "pending",
                            payoutAmount: 0,
                            payoutCurrency: batch.currency || "CDF",
                            isPaid: false,
                            createdAt: now,
                            updatedAt: now,
                        });
                    } catch (err) {
                        console.error(`[Scheduler] Failed to create task for batch ${doc.id}:`, err);
                    }
                }
            }
        }

        // Flag overdue tasks
        const pendingSnap = await db.collection("tasks")
            .where("status", "==", "pending")
            .get();

        let overdueCount = 0;
        for (const doc of pendingSnap.docs) {
            const data = doc.data();
            const dueMs = typeof data.dueDate === 'number' ? data.dueDate : data.dueDate?.toMillis?.() ?? Infinity;
            if (dueMs < now && !data.overdue) {
                await doc.ref.update({
                    overdue: true,
                    updatedAt: now,
                });
                overdueCount++;
            }
        }

        console.log(`[Scheduler] Processed ${batchesSnap.size} batches, flagged ${overdueCount} overdue tasks.`);
    });

/**
 * Clean up stale tasks that have been in_review for more than 7 days.
 * Runs weekly on Sunday at midnight.
 */
export const staleTaskCleanup = functions.pubsub
    .schedule("0 0 * * 0")
    .timeZone("Africa/Lagos")
    .onRun(async () => {
        const db = admin.firestore();
        const now = Date.now();
        const sevenDaysAgo = now - 7 * 24 * 60 * 60 * 1000;

        const reviewSnap = await db.collection("tasks")
            .where("status", "==", "in_review")
            .get();

        let staleCount = 0;
        for (const doc of reviewSnap.docs) {
            const data = doc.data();
            const updatedMs = typeof data.updatedAt === 'number' ? data.updatedAt : data.updatedAt?.toMillis?.() ?? now;
            if (updatedMs < sevenDaysAgo && !data.staleWarning) {
                await doc.ref.update({
                    staleWarning: true,
                    updatedAt: now,
                });
                staleCount++;
            }
        }

        console.log(`[StaleCleanup] Flagged ${staleCount} stale tasks.`);
    });
