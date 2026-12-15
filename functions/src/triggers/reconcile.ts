import * as functions from "firebase-functions";
import * as admin from "firebase-admin";
import { checkPayoutStatus } from "../utils/pawapay";
import { confirmPayout, refundPayout, isOpenPayout } from "../utils/payout-ledger";
import { isAccountActive } from "../utils/wallet";

/**
 * A payout the provider has never heard of is only treated as failed once it
 * is this old, so a status check cannot race the original request.
 */
const NOT_FOUND_GRACE_MS = 30 * 60 * 1000;

export type ReconcileResult = "confirmed" | "refunded" | "still_open" | "not_open";

/** Ask the provider about one open payout and settle it if the answer is final. */
export async function reconcilePayout(
    db: FirebaseFirestore.Firestore,
    payoutId: string
): Promise<{ result: ReconcileResult; message: string }> {
    const txnDoc = await db.collection("transactions").doc(payoutId).get();
    if (!txnDoc.exists || !isOpenPayout(txnDoc.data()!)) {
        return { result: "not_open", message: "This payout is not waiting for a verdict." };
    }
    const txn = txnDoc.data()!;
    const { verdict, message } = await checkPayoutStatus(payoutId);

    if (verdict === "completed") {
        await confirmPayout(db, payoutId);
        return { result: "confirmed", message };
    }
    if (verdict === "failed") {
        await refundPayout(db, payoutId, message);
        return { result: "refunded", message };
    }
    if (verdict === "not_found") {
        const createdMs = typeof txn.createdAt === "number" ? txn.createdAt : txn.createdAt?.toMillis?.() ?? 0;
        // Never auto-refund on "no record" once the provider had accepted the
        // payout: that contradiction needs a human (admin "mark paid / not received").
        if (txn.providerStatus !== "accepted" && Date.now() - createdMs > NOT_FOUND_GRACE_MS) {
            await refundPayout(db, payoutId, message);
            return { result: "refunded", message };
        }
    }
    return { result: "still_open", message };
}

/**
 * reconcileHeldPayouts
 *
 * Every 30 minutes, asks the payment provider about payouts whose outcome is
 * not final: those held after a timeout ('pending_reconciliation') and those
 * the provider accepted but has not yet confirmed delivered.
 */
export const reconcileHeldPayouts = functions.pubsub
    .schedule("every 30 minutes")
    .onRun(async () => {
        const db = admin.firestore();
        const [held, accepted, stuck] = await Promise.all([
            db.collection("transactions").where("status", "==", "pending_reconciliation").limit(100).get(),
            db.collection("transactions").where("providerStatus", "==", "accepted").limit(100).get(),
            // 'pending' normally lasts seconds; older ones mean the function died mid-payout.
            db.collection("transactions").where("status", "==", "pending").limit(100).get(),
        ]);
        const stuckBefore = Date.now() - 10 * 60 * 1000;
        const ids = new Set<string>();
        [...held.docs, ...accepted.docs].forEach(d => {
            if (isOpenPayout(d.data())) ids.add(d.id);
        });
        stuck.docs.forEach(d => {
            const t = d.data();
            const createdMs = typeof t.createdAt === "number" ? t.createdAt : t.createdAt?.toMillis?.() ?? 0;
            if (isOpenPayout(t) && createdMs < stuckBefore) ids.add(d.id);
        });

        const counts: Record<string, number> = {};
        for (const payoutId of ids) {
            try {
                const { result } = await reconcilePayout(db, payoutId);
                counts[result] = (counts[result] || 0) + 1;
            } catch (error) {
                console.error(`[Reconcile] payoutId=${payoutId} failed:`, error);
                counts.error = (counts.error || 0) + 1;
            }
        }
        console.log(`[Reconcile] checked ${ids.size} payouts:`, JSON.stringify(counts));
        return null;
    });

/**
 * resolveHeldPayout
 *
 * Admin-only. Settles a payout that is on hold:
 * - action 'check':       ask the provider and apply its verdict if final.
 * - action 'mark_paid':   the admin confirms the operator received the money.
 * - action 'mark_failed': the admin confirms it never arrived; the funder is
 *                         refunded and the task goes back to review.
 */
export const resolveHeldPayout = functions.https.onCall(async (data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError("unauthenticated", "Authentication required.");
    }
    const payoutId = typeof data?.payoutId === "string" ? data.payoutId : "";
    const action = data?.action;
    if (!payoutId || !["check", "mark_paid", "mark_failed"].includes(action)) {
        throw new functions.https.HttpsError(
            "invalid-argument",
            "payoutId and action ('check' | 'mark_paid' | 'mark_failed') are required."
        );
    }

    const db = admin.firestore();
    const callerDoc = await db.collection("users").doc(context.auth.uid).get();
    const caller = callerDoc.data();
    if (!caller || caller.role !== "admin" || !isAccountActive(caller)) {
        throw new functions.https.HttpsError("permission-denied", "Only admins can resolve held payouts.");
    }

    const txnDoc = await db.collection("transactions").doc(payoutId).get();
    if (!txnDoc.exists || txnDoc.data()!.type !== "payout") {
        throw new functions.https.HttpsError("not-found", "Payout not found.");
    }
    if (!isOpenPayout(txnDoc.data()!)) {
        throw new functions.https.HttpsError("failed-precondition", "This payout is already settled.");
    }

    let result: ReconcileResult;
    let message: string;
    if (action === "check") {
        ({ result, message } = await reconcilePayout(db, payoutId));
    } else if (action === "mark_paid") {
        const done = await confirmPayout(db, payoutId);
        result = done ? "confirmed" : "not_open";
        message = "Marked as paid by an administrator.";
    } else {
        const done = await refundPayout(db, payoutId, "Marked as not delivered by an administrator.");
        result = done ? "refunded" : "not_open";
        message = "Marked as not delivered by an administrator; the funder was refunded.";
    }

    if (result === "confirmed" || result === "refunded") {
        await db.collection("audit_logs").add({
            action: result === "confirmed" ? "payout_confirmed" : "payout_refunded",
            targetDocId: payoutId,
            method: action,
            resolvedBy: context.auth.uid,
            detail: message,
            timestamp: admin.firestore.FieldValue.serverTimestamp(),
        });
    }

    return { success: true, result, message };
});
