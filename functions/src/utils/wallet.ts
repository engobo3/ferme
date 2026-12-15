/**
 * Per-currency wallet for funders.
 *
 * A funder holds one balance per currency (`balances.CDF`, `balances.XOF`, ...)
 * so a Kinshasa payout can never be paid out of Cotonou money, or the reverse.
 *
 * Older profiles only have the single `availableBalance` / `totalInvested`
 * numbers. Those are read as being in the funder's home currency (XOF for
 * Cotonou, CDF otherwise) until the first wallet write, which stores the
 * per-currency maps. From then on the maps are the source of truth, and the
 * two legacy numbers are kept as a mirror of the home-currency amounts.
 */

export type WalletAmounts = Record<string, number>;

export interface Wallet {
    home: string;
    balances: WalletAmounts;
    invested: WalletAmounts;
}

type UserData = FirebaseFirestore.DocumentData;

export function homeCurrency(user: UserData): string {
    if (typeof user.currency === "string" && user.currency) {
        return user.currency.toUpperCase();
    }
    return String(user.region || "").toLowerCase() === "cotonou" ? "XOF" : "CDF";
}

function cleanAmounts(raw: unknown): WalletAmounts | null {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const out: WalletAmounts = {};
    for (const [currency, value] of Object.entries(raw as Record<string, unknown>)) {
        const n = Number(value);
        if (Number.isFinite(n)) out[currency] = n;
    }
    return out;
}

export function readWallet(user: UserData): Wallet {
    const home = homeCurrency(user);
    const balances = cleanAmounts(user.balances) ?? { [home]: Number(user.availableBalance) || 0 };
    const invested = cleanAmounts(user.investedByCurrency) ?? { [home]: Number(user.totalInvested) || 0 };
    return { home, balances, invested };
}

export function balanceIn(user: UserData, currency: string): number {
    return readWallet(user).balances[currency] || 0;
}

/**
 * Firestore update payload that moves `amount` of `currency` out of the
 * available balance and into "invested" (a spend), or back (a refund).
 */
export function walletUpdate(
    user: UserData,
    currency: string,
    amount: number,
    direction: "spend" | "refund"
): Record<string, unknown> {
    const { home, balances, invested } = readWallet(user);
    const signed = direction === "spend" ? amount : -amount;
    balances[currency] = (balances[currency] || 0) - signed;
    invested[currency] = Math.max(0, (invested[currency] || 0) + signed);
    return {
        balances,
        investedByCurrency: invested,
        availableBalance: balances[home] || 0,
        totalInvested: invested[home] || 0,
    };
}

/** Pending (awaiting admin approval) and suspended accounts may not act. */
export function isAccountActive(user: UserData | undefined): boolean {
    if (!user) return false;
    return user.accountStatus !== "pending" && user.accountStatus !== "suspended";
}
