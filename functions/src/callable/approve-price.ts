import * as functions from "firebase-functions";
import * as admin from "firebase-admin";
import { isAccountActive } from "../utils/wallet";

/**
 * approveSupplierPrice
 *
 * Admin/Funder approves or rejects a supplier's price submission.
 * When approved, dynamically recalculates the regional benchmark
 * using a weighted moving average so the system learns real market prices.
 */
export const approveSupplierPrice = functions.https.onCall(async (data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError("unauthenticated", "Authentication required.");
    }

    const { priceId, action } = data;
    if (!priceId || !['approved', 'rejected'].includes(action)) {
        throw new functions.https.HttpsError("invalid-argument", "priceId and action ('approved' | 'rejected') required.");
    }

    const db = admin.firestore();
    const userId = context.auth.uid;

    // Only admin or funder can approve
    const userDoc = await db.collection("users").doc(userId).get();
    if (!userDoc.exists) {
        throw new functions.https.HttpsError("not-found", "User not found.");
    }
    const userRole = userDoc.data()?.role;
    if ((userRole !== 'admin' && userRole !== 'funder') || !isAccountActive(userDoc.data())) {
        throw new functions.https.HttpsError("permission-denied", "Only admins and funders can approve prices.");
    }

    // Review the submission and move the benchmark atomically, so a repeated or
    // concurrent approval can never average the same price into the benchmark twice.
    const priceRef = db.collection("supplier_prices").doc(priceId);
    const { priceData, resolvedCurrency } = await db.runTransaction(async (transaction) => {
        const priceDoc = await transaction.get(priceRef);
        if (!priceDoc.exists) {
            throw new functions.https.HttpsError("not-found", "Price submission not found.");
        }
        const priceData = priceDoc.data()!;

        if (priceData.status === 'approved' || priceData.status === 'rejected') {
            throw new functions.https.HttpsError("failed-precondition",
                `Price submission has already been ${priceData.status}.`);
        }
        if (priceData.supplierId === userId) {
            throw new functions.https.HttpsError("permission-denied", "You cannot review your own price submission.");
        }

        const resolvedCurrency = priceData.currency || (priceData.region === 'cotonou' ? 'XOF' : 'CDF');
        const unitPrice = Number(priceData.unitPrice);

        if (action === 'approved') {
            if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
                throw new functions.https.HttpsError("failed-precondition",
                    "This submission has no valid unit price and cannot be approved.");
            }
            await updateBenchmarkWithNewPrice(
                db,
                transaction,
                priceData.category,
                priceData.region || 'kinshasa',
                resolvedCurrency,
                unitPrice
            );
        }

        transaction.update(priceRef, {
            status: action,
            reviewedBy: userId,
            reviewedAt: admin.firestore.FieldValue.serverTimestamp(),
        });

        return { priceData, resolvedCurrency };
    });

    // Audit log
    await db.collection("audit_logs").add({
        action: `price_${action}`,
        targetDocId: priceId,
        targetUserId: priceData.supplierId,
        reviewedBy: userId,
        category: priceData.category,
        unitPrice: priceData.unitPrice,
        currency: resolvedCurrency,
        timestamp: admin.firestore.FieldValue.serverTimestamp(),
    });

    return {
        success: true,
        message: `Price submission ${action}.`,
    };
});

/**
 * Dynamically recalculate regional benchmark using a
 * weighted moving average. New approved prices shift the
 * benchmark toward real market conditions.
 *
 * Formula: newAvg = (oldAvg * sampleSize + newPrice) / (sampleSize + 1)
 */
async function updateBenchmarkWithNewPrice(
    db: admin.firestore.Firestore,
    transaction: admin.firestore.Transaction,
    category: string,
    region: string,
    currency: string,
    newPrice: number
): Promise<void> {
    // Transactional read: must happen before any write in the transaction.
    const benchmarkSnap = await transaction.get(
        db.collection("price_benchmarks")
            .where("materialCategory", "==", category)
            .where("region", "==", region)
            .where("currency", "==", currency)
            .limit(1)
    );

    if (benchmarkSnap.empty) {
        // No benchmark exists yet — create one from this price.
        // Deterministic id so two concurrent first approvals cannot create duplicates.
        const benchmarkId = `${category}_${region}_${currency}`.replace(/[^A-Za-z0-9_-]/g, "-");
        transaction.set(db.collection("price_benchmarks").doc(benchmarkId), {
            materialCategory: category,
            region,
            avgPrice: newPrice,
            minPrice: newPrice,
            maxPrice: newPrice,
            currency,
            sampleSize: 1,
            lastUpdated: Date.now(),
        }, { merge: true });
        return;
    }

    const benchmarkRef = benchmarkSnap.docs[0].ref;
    const benchmark = benchmarkSnap.docs[0].data();

    const oldAvg = Number(benchmark.avgPrice);
    const sampleSize = Number(benchmark.sampleSize) > 0 ? Number(benchmark.sampleSize) : 1;
    const hasOldAvg = Number.isFinite(oldAvg) && oldAvg > 0;

    // Weighted moving average (a missing or zero benchmark is simply replaced)
    const newAvg = hasOldAvg
        ? Math.round((oldAvg * sampleSize + newPrice) / (sampleSize + 1))
        : newPrice;
    const newMin = Number.isFinite(Number(benchmark.minPrice)) ? Math.min(Number(benchmark.minPrice), newPrice) : newPrice;
    const newMax = Number.isFinite(Number(benchmark.maxPrice)) ? Math.max(Number(benchmark.maxPrice), newPrice) : newPrice;

    transaction.update(benchmarkRef, {
        avgPrice: newAvg,
        minPrice: newMin,
        maxPrice: newMax,
        currency,
        sampleSize: hasOldAvg ? sampleSize + 1 : 1,
        lastUpdated: Date.now(),
    });
}
