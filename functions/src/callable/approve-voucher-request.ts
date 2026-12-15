import { randomBytes } from "crypto";
import * as functions from "firebase-functions";
import * as admin from "firebase-admin";
import { balanceIn, homeCurrency, isAccountActive, walletUpdate } from "../utils/wallet";

/**
 * approveVoucherRequest
 *
 * Callable function for Funders/Admins to approve or reject an operator's
 * restricted voucher request. When approved, atomically reserves funds from
 * the funder's balance and mints an active Voucher document.
 */
export const approveVoucherRequest = functions.https.onCall(async (data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError("unauthenticated", "Authentication required.");
    }

    const { requestId, action } = data;
    if (!requestId || !["approved", "rejected"].includes(action)) {
        throw new functions.https.HttpsError(
            "invalid-argument",
            "requestId and action ('approved' | 'rejected') are required."
        );
    }

    const userId = context.auth.uid;
    const db = admin.firestore();

    return db.runTransaction(async (transaction) => {
        const userRef = db.collection("users").doc(userId);
        const requestRef = db.collection("voucher_requests").doc(requestId);

        const [userDoc, requestDoc] = await Promise.all([
            transaction.get(userRef),
            transaction.get(requestRef),
        ]);

        if (!userDoc.exists) {
            throw new functions.https.HttpsError("not-found", "User profile not found.");
        }
        const userData = userDoc.data()!;
        if (userData.role !== "funder" && userData.role !== "admin") {
            throw new functions.https.HttpsError(
                "permission-denied",
                "Only funders and admins can review voucher requests."
            );
        }

        if (!isAccountActive(userData)) {
            throw new functions.https.HttpsError("permission-denied", "This account is not active.");
        }

        if (!requestDoc.exists) {
            throw new functions.https.HttpsError("not-found", "Voucher request not found.");
        }
        const reqData = requestDoc.data()!;
        if (reqData.status !== "pending_approval") {
            throw new functions.https.HttpsError(
                "failed-precondition",
                `Voucher request is already ${reqData.status}.`
            );
        }

        // A funder reviews requests for their own farm only; admins review any.
        const requestFarmId = typeof reqData.farmId === "string" ? reqData.farmId : "";
        if (userData.role !== "admin") {
            const farmDoc = requestFarmId
                ? await transaction.get(db.collection("farms").doc(requestFarmId))
                : null;
            if (!farmDoc || !farmDoc.exists || farmDoc.data()!.ownerId !== userId) {
                throw new functions.https.HttpsError(
                    "permission-denied",
                    "This request belongs to a farm you do not own."
                );
            }
        }

        const now = Date.now();

        if (action === "rejected") {
            transaction.update(requestRef, {
                status: "rejected",
                reviewedBy: userId,
                reviewedAt: now,
            });
            return {
                success: true,
                status: "rejected",
                message: "Demande de bon refusée.",
            };
        }

        const amount = Number(reqData.amount);
        if (!Number.isFinite(amount) || amount <= 0) {
            throw new functions.https.HttpsError("invalid-argument", "Invalid voucher amount.");
        }

        const currency = String(reqData.currency || homeCurrency(userData)).toUpperCase();
        const currentBalance = balanceIn(userData, currency);
        if (currentBalance < amount) {
            throw new functions.https.HttpsError(
                "resource-exhausted",
                "Solde disponible insuffisant pour émettre ce bon."
            );
        }

        // Generate a human-readable voucher code (e.g., BON-7F3K9A)
        const suffix = randomBytes(5).toString("hex").toUpperCase().slice(0, 8);
        const voucherId = `BON-${suffix}`;
        const voucherRef = db.collection("vouchers").doc(voucherId);
        // Never overwrite a live voucher if the generated code happens to exist.
        const existingVoucher = await transaction.get(voucherRef);
        if (existingVoucher.exists) {
            throw new functions.https.HttpsError("aborted", "Voucher code collision, please retry.");
        }
        const voucherPayload = {
            id: voucherId,
            farmId: requestFarmId || null,
            issuedTo: reqData.requestedBy,
            issuedBy: userId,
            amount,
            currency,
            purpose: reqData.purpose || reqData.description || "Achat de fournitures",
            // The mobile app writes `restrictedTo` (array); older/seeded requests use a single category field.
            restrictedTo: Array.isArray(reqData.restrictedTo) && reqData.restrictedTo.length > 0
                ? reqData.restrictedTo
                : (reqData.purposeCategory || reqData.category)
                    ? [reqData.purposeCategory || reqData.category]
                    : [],
            restrictedSupplierIds: reqData.supplierId ? [reqData.supplierId] : [],
            status: "active",
            amountRedeemed: 0,
            redemptions: [],
            expiresAt: now + 30 * 24 * 60 * 60 * 1000, // 30 days validity
            createdAt: now,
        };

        transaction.set(voucherRef, voucherPayload);

        transaction.update(userRef, {
            ...walletUpdate(userData, currency, amount, "spend"),
            updatedAt: now,
        });

        transaction.update(requestRef, {
            status: "approved",
            voucherId,
            reviewedBy: userId,
            reviewedAt: now,
        });

        const auditRef = db.collection("audit_logs").doc();
        transaction.set(auditRef, {
            action: "voucher_issued",
            targetDocId: voucherId,
            requestId,
            issuedBy: userId,
            issuedTo: reqData.requestedBy,
            amount,
            currency,
            timestamp: admin.firestore.FieldValue.serverTimestamp(),
        });

        return {
            success: true,
            status: "approved",
            voucherId,
            message: `Bon ${voucherId} émis avec succès.`,
        };
    });
});
