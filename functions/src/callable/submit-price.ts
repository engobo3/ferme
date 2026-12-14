import * as functions from "firebase-functions";
import * as admin from "firebase-admin";

/**
 * submitSupplierPrice
 *
 * Callable function for suppliers to submit their current prices.
 * Prices are stored for benchmarking and validated against regional averages.
 * 
 * ANTI-GOUGING: Implements a 3-strikes system.
 *   - Strike 1-2: Price is flagged, supplier is warned
 *   - Strike 3: Supplier account is automatically suspended
 */
const MAX_ENTRIES = 50;
const CURRENCY_BY_REGION: Record<string, string> = { kinshasa: 'CDF', cotonou: 'XOF' };

export const submitSupplierPrice = functions.https.onCall(async (data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError("unauthenticated", "Authentication required.");
    }

    const { entries, region: submittedRegion, currency: submittedCurrency } = data;
    if (!entries || !Array.isArray(entries) || entries.length === 0) {
        throw new functions.https.HttpsError("invalid-argument", "entries array is required");
    }
    if (entries.length > MAX_ENTRIES) {
        throw new functions.https.HttpsError("invalid-argument", `At most ${MAX_ENTRIES} prices per submission.`);
    }
    // Validate every entry before writing anything, so a bad row cannot leave a
    // half-recorded submission or put NaN into the price book.
    const isShortText = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
    entries.forEach((entry: any, i: number) => {
        const price = entry?.unitPrice;
        if (!entry || !isShortText(entry.category, 60) || !isShortText(entry.name, 120)
            || !isShortText(entry.unit, 30)
            || typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
            throw new functions.https.HttpsError("invalid-argument",
                `Entry ${i + 1} is invalid: category, name, unit and a positive numeric unitPrice are required.`);
        }
    });

    const supplierId = context.auth.uid;
    const db = admin.firestore();

    // Verify supplier role and check suspension
    const supplierRef = db.collection("users").doc(supplierId);
    const supplierDoc = await supplierRef.get();
    if (!supplierDoc.exists || supplierDoc.data()?.role !== 'supplier') {
        throw new functions.https.HttpsError("permission-denied", "Only suppliers can submit prices.");
    }

    const supplier = supplierDoc.data()!;

    // Anti-Gouging: Block suspended suppliers
    if (supplier.accountStatus === 'suspended') {
        throw new functions.https.HttpsError(
            "permission-denied",
            "Your account has been suspended due to repeated price gouging violations. Contact support to appeal."
        );
    }

    // Region and currency decide which benchmark a price is checked against, so they
    // cannot be free text from the client: an unknown region or a foreign currency
    // would find no benchmark and skip the gouging check entirely.
    const rawRegion =
        (typeof submittedRegion === 'string' && submittedRegion.trim()) ||
        supplier.region ||
        'kinshasa';
    const region = String(rawRegion).toLowerCase();
    if (!(region in CURRENCY_BY_REGION)) {
        throw new functions.https.HttpsError("invalid-argument",
            `Unsupported region. Expected one of: ${Object.keys(CURRENCY_BY_REGION).join(', ')}.`);
    }
    const currency = CURRENCY_BY_REGION[region];
    if (typeof submittedCurrency === 'string' && submittedCurrency.trim()
        && submittedCurrency.trim().toUpperCase() !== currency) {
        throw new functions.https.HttpsError("invalid-argument",
            `Prices for ${region} must be in ${currency}.`);
    }

    const results: { name: string; status: string; variancePercent?: number; strikesRemaining?: number }[] = [];
    let newStrikes = 0;

    for (const entry of entries) {
        const { category, name, unitPrice, unit } = entry;

        // Look up regional benchmark matching category, region, and currency
        let benchmarkSnap = await db.collection("price_benchmarks")
            .where("materialCategory", "==", category)
            .where("region", "==", region)
            .where("currency", "==", currency)
            .limit(1)
            .get();

        // Fallback if legacy benchmark has no currency filter
        if (benchmarkSnap.empty) {
            benchmarkSnap = await db.collection("price_benchmarks")
                .where("materialCategory", "==", category)
                .where("region", "==", region)
                .limit(1)
                .get();
        }

        let variancePercent: number | undefined;
        let status = 'recorded';

        if (!benchmarkSnap.empty) {
            const benchmark = benchmarkSnap.docs[0].data();
            const avgPrice = Number(benchmark.avgPrice);
            if ((!benchmark.currency || benchmark.currency === currency)
                && Number.isFinite(avgPrice) && avgPrice > 0) {
                variancePercent = ((unitPrice - benchmark.avgPrice) / benchmark.avgPrice) * 100;

                if (variancePercent > 30) {
                    status = 'flagged';
                    newStrikes++;
                } else if (variancePercent < -20) {
                    status = 'flagged_low'; // suspiciously low — possible counterfeit
                }
            }
        }

        // Store the price submission
        await db.collection("supplier_prices").add({
            supplierId,
            supplierName: supplier.businessName || supplier.displayName || 'Fournisseur',
            category,
            name,
            unitPrice: Number(unitPrice),
            unit,
            region,
            currency,
            variancePercent: variancePercent !== undefined ? Math.round(variancePercent * 10) / 10 : null,
            status,
            submittedAt: Date.now(),
        });

        const currentStrikes = (supplier.gougingStrikes || 0) + newStrikes;
        results.push({
            name,
            status,
            variancePercent,
            strikesRemaining: status === 'flagged' ? Math.max(0, 3 - currentStrikes) : undefined,
        });
    }

    // Anti-Gouging: Update strikes and potentially suspend.
    // Done in a transaction on the supplier's current strike count so two
    // concurrent submissions cannot both slip under the suspension threshold.
    let totalStrikes = Number(supplier.gougingStrikes) || 0;
    if (newStrikes > 0) {
        totalStrikes = await db.runTransaction(async (transaction) => {
            const fresh = await transaction.get(supplierRef);
            const strikes = (Number(fresh.data()?.gougingStrikes) || 0) + newStrikes;
            const updatePayload: Record<string, any> = {
                gougingStrikes: strikes,
                lastGougingAt: admin.firestore.FieldValue.serverTimestamp(),
            };
            if (strikes >= 3) {
                updatePayload.accountStatus = 'suspended';
                updatePayload.suspendedAt = admin.firestore.FieldValue.serverTimestamp();
                updatePayload.suspensionReason = `Auto-suspended: ${strikes} price gouging violations detected.`;
            }
            transaction.update(supplierRef, updatePayload);
            return strikes;
        });

        // Log the violation to audit trail
        await db.collection("audit_logs").add({
            action: totalStrikes >= 3 ? 'supplier_suspended' : 'gouging_strike',
            targetUserId: supplierId,
            strikesTotal: totalStrikes,
            flaggedEntries: results.filter(r => r.status === 'flagged').map(r => r.name),
            severity: totalStrikes >= 3 ? 'critical' : 'warning',
            timestamp: admin.firestore.FieldValue.serverTimestamp(),
        });
    }

    return {
        success: true,
        message: `${entries.length} prices submitted`,
        results,
        warnings: totalStrikes >= 3
            ? ["ACCOUNT SUSPENDED: You have exceeded the maximum number of price gouging violations."]
            : totalStrikes > 0
                ? [`Warning: ${totalStrikes}/3 price gouging strikes. ${3 - totalStrikes} remaining before suspension.`]
                : [],
    };
});
