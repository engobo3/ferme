import * as functions from "firebase-functions";
import * as admin from "firebase-admin";
import { v4 as uuidv4 } from "uuid";
import { sendPayout, resolvePayoutRoute, isLivePayoutMode } from "../utils/pawapay";
import { balanceIn, homeCurrency, isAccountActive, walletUpdate } from "../utils/wallet";
import { refundPayout } from "../utils/payout-ledger";

/**
 * approveAndPayTask
 *
 * Callable Cloud Function triggered by the Funder (Investor) to approve a task.
 *
 * Flow:
 * 1. Checks Funder Balance.
 * 2. Checks Task Validity (Must be 'in_review').
 * 3. Idempotency Check (Has this task already been paid?).
 * 4. Atomic DB Update: Deduct Balance, Mark Task 'Completed', Create Transaction Record.
 * 5. Calls PawaPay API to disburse funds to the Operator's mobile money wallet.
 * 6. If the provider definitively refuses, everything from step 4 is undone so the
 *    task can be approved again. If the outcome is unknown (timeout, 5xx), nothing is
 *    undone and the payout is held as 'pending_reconciliation' to avoid paying twice.
 */
export const approveAndPayTask = functions.https.onCall(async (data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError("unauthenticated", "Authentication required.");
    }

    const { taskId } = data;
    if (!taskId) {
        throw new functions.https.HttpsError("invalid-argument", "taskId is required");
    }

    const funderId = context.auth.uid;
    const db = admin.firestore();
    const payoutId = uuidv4();

    // --- Security: 24h Rolling Payout Velocity Limit (Currency-Aware) ---
    // Equivalent to ~$10,000 USD per 24h in each launch currency
    const DAILY_LIMIT_BY_CURRENCY: Record<string, number> = {
        CDF: 28_000_000,
        XOF: 6_000_000,
        USD: 10_000,
    };
    const twentyFourHoursAgoMs = Date.now() - 24 * 60 * 60 * 1000;

    const recentPayoutsSnap = await db.collection("transactions")
        .where("userId", "==", funderId)
        .where("type", "==", "payout")
        .get();

    const recentTotalsByCurrency: Record<string, number> = {};
    recentPayoutsSnap.forEach(docSnap => {
        const d = docSnap.data();
        const createdMs = typeof d.createdAt === 'number'
            ? d.createdAt
            : d.createdAt?.toMillis?.() ?? 0;
        if (createdMs >= twentyFourHoursAgoMs && d.status !== 'failed') {
            const curr = d.currency || 'CDF';
            recentTotalsByCurrency[curr] = (recentTotalsByCurrency[curr] || 0) + (Number(d.amount) || 0);
        }
    });

    // --- Pre-Transaction Idempotency Check ---
    // Uses a dedicated lock document for transactional safety
    const lockRef = db.collection("payout_locks").doc(taskId);

    // --- Transaction: Validate & Write (NO side effects) ---
    const txnResult = await db.runTransaction(async (transaction) => {
        // Transactional idempotency check via lock document
        const lockDoc = await transaction.get(lockRef);
        if (lockDoc.exists) {
            throw new functions.https.HttpsError("already-exists", "This task has already been paid.");
        }

        const taskRef = db.collection("tasks").doc(taskId);
        const funderRef = db.collection("users").doc(funderId);

        const taskDoc = await transaction.get(taskRef);
        const funderDoc = await transaction.get(funderRef);

        if (!taskDoc.exists || !funderDoc.exists) {
            throw new functions.https.HttpsError("not-found", "Task or Funder not found.");
        }

        const taskData = taskDoc.data()!;
        const funderData = funderDoc.data()!;

        if (funderData.role !== 'funder' && funderData.role !== 'admin') {
            throw new functions.https.HttpsError("permission-denied", "Only Funders can approve.");
        }
        if (!isAccountActive(funderData)) {
            throw new functions.https.HttpsError("permission-denied", "This account is not active.");
        }
        // A funder pays only for work on their own farm; admins may approve anywhere.
        if (funderData.role !== 'admin') {
            const farmId = typeof taskData.farmId === 'string' ? taskData.farmId : '';
            const farmDoc = farmId ? await transaction.get(db.collection("farms").doc(farmId)) : null;
            if (!farmDoc || !farmDoc.exists || farmDoc.data()!.ownerId !== funderId) {
                throw new functions.https.HttpsError("permission-denied",
                    "This task belongs to a farm you do not own.");
            }
        }
        if (taskData.status !== 'in_review') {
            throw new functions.https.HttpsError("failed-precondition", `Task must be 'in_review'. Current: ${taskData.status}`);
        }

        // CDF and XOF have no minor unit in practice: work in whole units everywhere
        // so the ledger and the provider always agree.
        const rawAmount = taskData.payoutAmount === undefined || taskData.payoutAmount === null
            ? 0
            : Number(taskData.payoutAmount);
        if (!Number.isFinite(rawAmount) || rawAmount < 0) {
            throw new functions.https.HttpsError("failed-precondition", "Task payout amount is invalid.");
        }
        const payoutAmount = Math.round(rawAmount);
        const payoutCurrency = String(taskData.payoutCurrency || homeCurrency(funderData)).toUpperCase();
        const dailyLimit = DAILY_LIMIT_BY_CURRENCY[payoutCurrency] ?? DAILY_LIMIT_BY_CURRENCY.CDF;
        const recentTotal = recentTotalsByCurrency[payoutCurrency] || 0;

        if (recentTotal + payoutAmount > dailyLimit) {
            throw new functions.https.HttpsError(
                "resource-exhausted",
                `Daily payout limit exceeded for ${payoutCurrency}. Disbursed ${recentTotal} in last 24h (limit: ${dailyLimit}).`
            );
        }

        // Each currency has its own balance: CDF work is never paid from XOF money.
        const currentBalance = balanceIn(funderData, payoutCurrency);

        if (currentBalance < payoutAmount) {
            throw new functions.https.HttpsError("resource-exhausted",
                `Insufficient ${payoutCurrency} wallet balance.`);
        }

        // Nothing to pay (e.g. scheduler-generated routine tasks): approve without a payout.
        if (payoutAmount === 0) {
            transaction.update(taskRef, {
                status: 'completed',
                isPaid: false,
                approvedBy: funderId,
                updatedAt: Date.now(),
            });
            return { noPayout: true as const };
        }

        const operatorId = taskData.assignedTo;
        if (!operatorId || typeof operatorId !== 'string') {
            throw new functions.https.HttpsError("failed-precondition", "Task has no assigned operator to pay.");
        }
        const operatorDoc = await transaction.get(db.collection("users").doc(operatorId));
        if (!operatorDoc.exists) {
            throw new functions.https.HttpsError("not-found", "Operator profile not found.");
        }
        const operatorData = operatorDoc.data()!;
        const recipientPhoneNumber = operatorData.phoneNumber || operatorData.phone;
        const digitsOnly = String(recipientPhoneNumber || '').replace(/\D/g, '');
        if (!recipientPhoneNumber || digitsOnly.length < 8 || digitsOnly.length > 15) {
            throw new functions.https.HttpsError("invalid-argument",
                "Operator phone number is missing or invalid. Cannot process payout.");
        }
        // Refuse before committing anything if the number cannot be routed to an operator.
        const { route, reason: routeReason } = resolvePayoutRoute(String(recipientPhoneNumber), payoutCurrency);
        if (!route) {
            throw new functions.https.HttpsError("failed-precondition",
                `Cannot pay this operator: ${routeReason}`);
        }
        const simulated = !isLivePayoutMode();

        const now = Date.now();

        // Set lock document to prevent duplicate processing
        transaction.set(lockRef, { taskId, payoutId, createdAt: now });

        // Atomic DB updates
        transaction.update(funderRef, {
            ...walletUpdate(funderData, payoutCurrency, payoutAmount, "spend"),
            updatedAt: now,
        });

        transaction.update(taskRef, {
            status: 'completed',
            isPaid: true,
            payoutId,
            paidAt: now,
            updatedAt: now,
        });

        const transactionRef = db.collection("transactions").doc(payoutId);
        transaction.set(transactionRef, {
            id: payoutId,
            userId: funderId,
            amount: payoutAmount,
            currency: payoutCurrency,
            type: 'payout',
            relatedId: taskId,
            description: `Paiement tâche : ${taskData.title}`,
            status: 'pending',
            recipient: recipientPhoneNumber,
            correspondent: route.correspondent,
            simulated,
            createdAt: now,
        });

        // Return data needed for post-transaction payout call
        return { noPayout: false as const, payoutAmount, payoutCurrency, recipientPhoneNumber };
    });

    if (txnResult.noPayout) {
        return { success: true, payoutId: null, simulated: false, message: "Task approved. No payout was due." };
    }

    const taskRef = db.collection("tasks").doc(taskId);
    const transactionRef = db.collection("transactions").doc(payoutId);

    // Undo the ledger changes after a definitive refusal so the task can be approved again.
    const revertPayout = (failureReason: string) => refundPayout(db, payoutId, failureReason);

    // Hold everything as-is when we cannot tell whether the money moved.
    const holdForReconciliation = async (failureReason: string) => {
        const now = Date.now();
        await transactionRef.update({ status: 'pending_reconciliation', failureReason, updatedAt: now });
        await taskRef.update({ payoutStatus: 'unconfirmed', updatedAt: now });
    };

    // --- Post-Transaction: External API Call (safe from retries) ---
    let result;
    try {
        result = await sendPayout({
            payoutId,
            amount: txnResult.payoutAmount,
            currency: txnResult.payoutCurrency,
            recipientPhone: txnResult.recipientPhoneNumber,
        });
    } catch (error) {
        // sendPayout reports failures in its result; a throw here means we lost track of the call.
        console.error(`[Payout] sendPayout threw for payoutId=${payoutId}:`, error);
        await holdForReconciliation("Payout call failed unexpectedly.");
        return {
            success: false,
            pending: true,
            payoutId,
            message: "The payment could not be confirmed. It is on hold for manual reconciliation; do not pay again.",
        };
    }

    if (result.outcome === 'sent') {
        await transactionRef.update({
            status: 'completed',
            simulated: result.simulated,
            // 'accepted' is not yet 'delivered': reconcileHeldPayouts follows it up.
            providerStatus: result.simulated ? 'simulated' : 'accepted',
            updatedAt: Date.now(),
        });
        return {
            success: true,
            payoutId,
            simulated: result.simulated,
            message: result.simulated
                ? "Task approved. Payout simulated: no live payment provider is configured, so no money was sent."
                : "Payment processed successfully.",
        };
    }

    if (result.outcome === 'rejected') {
        console.error(`[Payout] Rejected payoutId=${payoutId}, taskId=${taskId}: ${result.message}`);
        await revertPayout(result.message);
        throw new functions.https.HttpsError("aborted",
            `Payment was not sent: ${result.message} The task is back in review and no funds were deducted.`);
    }

    console.error(`[Payout] Unconfirmed payoutId=${payoutId}, taskId=${taskId}: ${result.message}`);
    await holdForReconciliation(result.message);
    return {
        success: false,
        pending: true,
        payoutId,
        message: "The payment could not be confirmed. It is on hold for manual reconciliation; do not pay again.",
    };
});
