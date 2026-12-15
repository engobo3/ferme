import axios from "axios";

const PAWAPAY_API_URL = process.env.PAWAPAY_API_URL || "https://api.sandbox.pawapay.cloud";
const PAWAPAY_AUTH_TOKEN = process.env.PAWAPAY_AUTH_TOKEN || "TEST_TOKEN";

export interface PayoutRequest {
    payoutId: string;
    amount: number;
    currency: string;
    recipientPhone: string;
    correspondent?: string;
    country?: string;
}

export type PayoutCountry = "COD" | "BEN";

export interface PayoutRoute {
    /** Full international MSISDN, digits only (e.g. 243812345678). */
    msisdn: string;
    correspondent: string;
    country: PayoutCountry;
}

/**
 * How a payout attempt ended, as far as we can tell:
 * - `sent`:     the provider accepted it (or sandbox simulated it).
 * - `rejected`: the provider definitively refused it, or we never sent it. Safe to undo locally.
 * - `unknown`:  we cannot tell (timeout, network error, 5xx, unrecognised reply). The money
 *               may or may not move, so it must NOT be undone or retried automatically.
 */
export type PayoutOutcome = "sent" | "rejected" | "unknown";

export interface PayoutResult {
    outcome: PayoutOutcome;
    /** True only when outcome === "sent". Kept for existing callers. */
    success: boolean;
    /** True when no live provider token is configured and nothing was actually sent. */
    simulated: boolean;
    correspondent: string;
    country: string;
    message: string;
}

/** True when a live provider token is configured (otherwise payouts are simulated). */
export function isLivePayoutMode(): boolean {
    return !!PAWAPAY_AUTH_TOKEN && PAWAPAY_AUTH_TOKEN !== "TEST_TOKEN";
}

// DRC operator prefixes (national significant number, 9 digits).
const DRC_PREFIXES: { correspondent: string; prefixes: string[] }[] = [
    { correspondent: "VODACOM_MPESA_COD", prefixes: ["81", "82", "83"] },
    { correspondent: "AIRTEL_COD", prefixes: ["97", "98", "99"] },
    { correspondent: "ORANGE_COD", prefixes: ["80", "84", "85", "89"] },
];

/**
 * Normalise a phone number to a full international MSISDN and pick the PawaPay
 * correspondent for it. Returns `null` with a reason when the number cannot be
 * routed (unknown operator, wrong length, or a country that does not match the
 * payout currency) so the caller can refuse BEFORE committing anything.
 */
export function resolvePayoutRoute(
    phone: string,
    currency: string
): { route: PayoutRoute | null; reason?: string } {
    const digits = String(phone || "").replace(/\D/g, "").replace(/^00/, "");
    if (!digits) {
        return { route: null, reason: "Phone number is missing." };
    }

    let country: PayoutCountry;
    let national: string;
    if (digits.startsWith("243")) {
        country = "COD";
        national = digits.slice(3);
    } else if (digits.startsWith("229")) {
        country = "BEN";
        national = digits.slice(3);
    } else {
        // Local format: the payout currency tells us which country it belongs to.
        country = currency === "XOF" ? "BEN" : "COD";
        national = digits;
    }

    // DRC mobile money runs in both CDF and USD; Benin in XOF only.
    const allowedCurrencies = country === "BEN" ? ["XOF"] : ["CDF", "USD"];
    if (!allowedCurrencies.includes(currency)) {
        return {
            route: null,
            reason: `Phone number is in ${country} but the payout currency is ${currency}.`,
        };
    }

    if (country === "COD") {
        national = national.replace(/^0/, "");
        if (national.length !== 9) {
            return { route: null, reason: "DRC phone number must have 9 digits after the country code." };
        }
        const match = DRC_PREFIXES.find(op => op.prefixes.includes(national.slice(0, 2)));
        if (!match) {
            return {
                route: null,
                reason: `No supported mobile-money operator for DRC prefix ${national.slice(0, 2)}.`,
            };
        }
        return { route: { msisdn: `243${national}`, correspondent: match.correspondent, country } };
    }

    // Benin: numbers moved from 8 to 10 digits (leading "01") in late 2024.
    if (national.length === 8) {
        national = `01${national}`;
    }
    if (national.length !== 10 || !national.startsWith("01")) {
        return { route: null, reason: "Benin phone number must have 10 digits starting with 01." };
    }
    const isMoov = /^01(64|65|94|95|98|99)/.test(national);
    return {
        route: {
            msisdn: `229${national}`,
            correspondent: isMoov ? "MOOV_BEN" : "MTN_MOMO_BEN",
            country,
        },
    };
}

/**
 * Resolve PawaPay correspondent and ISO-3166-1 alpha-3 country code
 * from phone number and currency. Kept for existing callers; prefer
 * `resolvePayoutRoute`, which also reports numbers that cannot be routed.
 */
export function resolveCorrespondentAndCountry(
    phone: string,
    currency: string
): { correspondent: string; country: PayoutCountry } {
    const { route } = resolvePayoutRoute(phone, currency);
    if (route) {
        return { correspondent: route.correspondent, country: route.country };
    }
    return currency === "XOF"
        ? { correspondent: "MTN_MOMO_BEN", country: "BEN" }
        : { correspondent: "VODACOM_MPESA_COD", country: "COD" };
}

/**
 * What the provider says about a payout we sent earlier:
 * - `completed`:   delivered to the recipient.
 * - `failed`:      definitively not delivered.
 * - `in_flight`:   accepted and still being processed.
 * - `not_found`:   the provider has no record of it (it was never accepted).
 * - `unavailable`: we could not ask (no live token, network error, odd reply).
 */
export type PayoutStatusVerdict = "completed" | "failed" | "in_flight" | "not_found" | "unavailable";

export interface PayoutStatusResult {
    verdict: PayoutStatusVerdict;
    message: string;
}

/** Ask PawaPay for the current status of a payout (GET /payouts/{payoutId}). */
export async function checkPayoutStatus(payoutId: string): Promise<PayoutStatusResult> {
    if (!isLivePayoutMode()) {
        return { verdict: "unavailable", message: "No live payment provider is configured." };
    }
    try {
        const response = await axios.get(`${PAWAPAY_API_URL}/payouts/${encodeURIComponent(payoutId)}`, {
            headers: { Authorization: `Bearer ${PAWAPAY_AUTH_TOKEN}` },
            timeout: 15000,
        });
        const body = response.data;
        const record = Array.isArray(body) ? body[0] : body;
        if (Array.isArray(body) && body.length === 0) {
            return { verdict: "not_found", message: "The payment provider has no record of this payout." };
        }
        const providerStatus = String(record?.status || "").toUpperCase();
        if (providerStatus === "COMPLETED") {
            return { verdict: "completed", message: "The payment provider confirms the payout was delivered." };
        }
        if (providerStatus === "FAILED" || providerStatus === "REJECTED") {
            const why = record?.failureReason?.failureMessage
                || record?.failureReason?.failureCode
                || record?.rejectionReason?.rejectionMessage
                || "no reason given";
            return { verdict: "failed", message: `The payment provider reports the payout failed: ${why}` };
        }
        if (["ACCEPTED", "ENQUEUED", "SUBMITTED", "PROCESSING"].includes(providerStatus)) {
            return { verdict: "in_flight", message: "The payout is still being processed by the provider." };
        }
        return {
            verdict: "unavailable",
            message: `Payment provider replied with status "${providerStatus || "unknown"}".`,
        };
    } catch (error) {
        const status = axios.isAxiosError(error) ? error.response?.status : undefined;
        console.error("PawaPay status check failed:", status ?? (error as Error)?.message);
        if (status === 404) {
            return { verdict: "not_found", message: "The payment provider has no record of this payout." };
        }
        return { verdict: "unavailable", message: "Could not reach the payment provider." };
    }
}

/**
 * Send a payout via the PawaPay mobile money API.
 * Uses a live HTTP call when PAWAPAY_AUTH_TOKEN is configured; otherwise it
 * simulates the payout (result.simulated === true) and sends nothing.
 */
export async function sendPayout(request: PayoutRequest): Promise<PayoutResult> {
    const { route, reason } = resolvePayoutRoute(request.recipientPhone, request.currency);
    if (!route) {
        return {
            outcome: "rejected",
            success: false,
            simulated: !isLivePayoutMode(),
            correspondent: request.correspondent || "",
            country: request.country || "",
            message: reason || "Recipient phone number cannot be routed.",
        };
    }

    const correspondent = request.correspondent || route.correspondent;
    const country = request.country || route.country;
    const amount = Math.round(request.amount);
    const base = { correspondent, country };

    if (!Number.isFinite(amount) || amount <= 0) {
        return {
            ...base,
            outcome: "rejected",
            success: false,
            simulated: !isLivePayoutMode(),
            message: "Payout amount must be a positive number.",
        };
    }

    if (!isLivePayoutMode()) {
        // Sandbox / emulator mode: nothing is sent.
        return {
            ...base,
            outcome: "sent",
            success: true,
            simulated: true,
            message: `Simulated payout ${request.payoutId} via ${correspondent} (${country}) — no money was sent.`,
        };
    }

    try {
        const response = await axios.post(
            `${PAWAPAY_API_URL}/payouts`,
            {
                payoutId: request.payoutId,
                amount: String(amount),
                currency: request.currency,
                correspondent,
                recipient: {
                    type: "MSISDN",
                    address: { value: route.msisdn },
                },
                customerTimestamp: new Date().toISOString(),
                statementDescription: `FarmTrust ${request.payoutId.slice(0, 8)}`,
                country,
            },
            {
                headers: { Authorization: `Bearer ${PAWAPAY_AUTH_TOKEN}` },
                timeout: 15000,
            }
        );

        // A 2xx reply is not proof of acceptance: the body carries the verdict.
        const providerStatus = String(response.data?.status || "").toUpperCase();
        if (providerStatus === "ACCEPTED" || providerStatus === "ENQUEUED") {
            return {
                ...base,
                outcome: "sent",
                success: true,
                simulated: false,
                message: `Payout ${request.payoutId} accepted by ${correspondent}.`,
            };
        }
        if (providerStatus === "REJECTED") {
            const why = response.data?.rejectionReason?.rejectionMessage
                || response.data?.rejectionReason?.rejectionCode
                || "no reason given";
            return {
                ...base,
                outcome: "rejected",
                success: false,
                simulated: false,
                message: `Payment provider rejected the payout: ${why}`,
            };
        }
        // DUPLICATE_IGNORED or anything unrecognised: an earlier request may be in flight.
        console.error("PawaPay returned an unexpected status:", providerStatus || "(none)");
        return {
            ...base,
            outcome: "unknown",
            success: false,
            simulated: false,
            message: `Payment provider replied with status "${providerStatus || "unknown"}".`,
        };
    } catch (error) {
        const status = axios.isAxiosError(error) ? error.response?.status : undefined;
        console.error("PawaPay API failed:", status ?? (error as Error)?.message);
        if (status && status >= 400 && status < 500) {
            // The provider refused the request outright; nothing was queued.
            return {
                ...base,
                outcome: "rejected",
                success: false,
                simulated: false,
                message: `Payment provider refused the request (HTTP ${status}).`,
            };
        }
        // Timeout, network failure or 5xx: the payout may still have been queued.
        return {
            ...base,
            outcome: "unknown",
            success: false,
            simulated: false,
            message: "Payment provider did not confirm the payout.",
        };
    }
}
