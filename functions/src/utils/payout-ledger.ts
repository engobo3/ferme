import * as admin from "firebase-admin";
import { walletUpdate } from "./wallet";

/** Payout transaction states that are still open to a final verdict. */
export function isOpenPayout(txn: FirebaseFirestore.DocumentData): boolean {
    if (txn.type !== "payout") return false;
    if (txn.status === "pending_reconciliation" || txn.status === "pending") return true;
    // Accepted by the provider but not yet confirmed delivered.
    return txn.status === "completed" && txn.providerStatus === "accepted";
}

/**
 * Undo a payout that did not reach the operator: refund the funder's wallet,
 * put the task back in review, mark the transaction failed and release the
 * lock so the task can be approved again. Safe to call twice.
 */
export async function refundPayout(
    db: FirebaseFirestore.Firestore,
    payoutId: string,
    failureReason: string
): Promise<boolean> {
    const txnRef = db.collection("transactions").doc(payoutId);
    return db.runTransaction(async (transaction) => {
        const txnDoc = await transaction.get(txnRef);
        if (!txnDoc.exists) return false;
        const txn = txnDoc.data()!;
        if (!isOpenPayout(txn)) return false;

        const funderRef = db.collection("users").doc(String(txn.userId));
        const taskRef = db.collection("tasks").doc(String(txn.relatedId));
        const [funderDoc, taskDoc] = await Promise.all([
            transaction.get(funderRef),
            transaction.get(taskRef),
        ]);
        const now = Date.now();

        if (funderDoc.exists) {
            transaction.update(funderRef, {
                ...walletUpdate(funderDoc.data()!, String(txn.currency || "CDF"), Number(txn.amount) || 0, "refund"),
                updatedAt: now,
            });
        }
        // Only touch the task if it still points at this payout.
        if (taskDoc.exists && taskDoc.data()!.payoutId === payoutId) {
            transaction.update(taskRef, {
                status: "in_review",
                isPaid: false,
                payoutId: admin.firestore.FieldValue.delete(),
                paidAt: admin.firestore.FieldValue.delete(),
                payoutStatus: admin.firestore.FieldValue.delete(),
                lastPayoutError: failureReason,
                updatedAt: now,
            });
            transaction.delete(db.collection("payout_locks").doc(String(txn.relatedId)));
        }
        transaction.update(txnRef, {
            status: "failed",
            providerStatus: "failed",
            failureReason,
            updatedAt: now,
        });
        return true;
    });
}

/** Record that the provider delivered the payout. Safe to call twice. */
export async function confirmPayout(
    db: FirebaseFirestore.Firestore,
    payoutId: string
): Promise<boolean> {
    const txnRef = db.collection("transactions").doc(payoutId);
    return db.runTransaction(async (transaction) => {
        const txnDoc = await transaction.get(txnRef);
        if (!txnDoc.exists) return false;
        const txn = txnDoc.data()!;
        if (!isOpenPayout(txn)) return false;

        const taskRef = db.collection("tasks").doc(String(txn.relatedId));
        const taskDoc = await transaction.get(taskRef);
        const now = Date.now();
        if (taskDoc.exists && taskDoc.data()!.payoutId === payoutId) {
            transaction.update(taskRef, {
                payoutStatus: admin.firestore.FieldValue.delete(),
                updatedAt: now,
            });
        }
        transaction.update(txnRef, {
            status: "completed",
            providerStatus: "completed",
            failureReason: admin.firestore.FieldValue.delete(),
            updatedAt: now,
        });
        return true;
    });
}
