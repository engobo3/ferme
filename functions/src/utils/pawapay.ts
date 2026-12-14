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

/**
 * Resolve PawaPay correspondent and ISO-3166-1 alpha-3 country code
 * from phone number and currency when not explicitly provided.
 */
export function resolveCorrespondentAndCountry(
    phone: string,
    currency: string
): { correspondent: string; country: "COD" | "BEN" } {
    const digits = phone.replace(/\D/g, "");
    const isBenin = digits.startsWith("229") || currency === "XOF";

    if (isBenin) {
        const national = digits.startsWith("229") ? digits.slice(3) : digits;
        const isMoov = /^(01)?(64|65|94|95|98|99)/.test(national);
        return {
            correspondent: isMoov ? "MOOV_BEN" : "MTN_MOMO_BEN",
            country: "BEN",
        };
    }

    const national = digits.startsWith("243") ? digits.slice(3) : digits.replace(/^0/, "");
    let correspondent = "VODACOM_MPESA_COD";
    if (/^(97|98|99)/.test(national)) {
        correspondent = "AIRTEL_COD";
    } else if (/^(80|84|85|89)/.test(national)) {
        correspondent = "ORANGE_COD";
    }
    return {
        correspondent,
        country: "COD",
    };
}

/**
 * Send a payout via PawaPay mobile money API.
 * Uses live HTTP call when PAWAPAY_AUTH_TOKEN is configured; otherwise runs
 * deterministic sandbox simulation for local emulator/testing.
 */
export async function sendPayout(
    request: PayoutRequest
): Promise<{ success: boolean; message: string; correspondent: string; country: string }> {
    const resolved = resolveCorrespondentAndCountry(request.recipientPhone, request.currency);
    const correspondent = request.correspondent || resolved.correspondent;
    const country = request.country || resolved.country;

    try {
        if (PAWAPAY_AUTH_TOKEN && PAWAPAY_AUTH_TOKEN !== "TEST_TOKEN") {
            await axios.post(
                `${PAWAPAY_API_URL}/payouts`,
                {
                    payoutId: request.payoutId,
                    amount: String(Math.round(request.amount)),
                    currency: request.currency,
                    correspondent,
                    recipient: {
                        type: "MSISDN",
                        address: { value: request.recipientPhone.replace(/\D/g, "") },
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
            return {
                success: true,
                correspondent,
                country,
                message: `Payout ${request.payoutId} dispatched via ${correspondent}`,
            };
        }

        // Sandbox / Emulator mode when PAWAPAY_AUTH_TOKEN is not set
        return {
            success: true,
            correspondent,
            country,
            message: `Sandbox payout ${request.payoutId} processed via ${correspondent} (${country})`,
        };
    } catch (error) {
        console.error("PawaPay API Failed:", error);
        return {
            success: false,
            correspondent,
            country,
            message: "Payment provider failed",
        };
    }
}
