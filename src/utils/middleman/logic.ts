import type { WalletEntry, WalletSnapshot } from "#types/Wallet";

/** States in which we hold the seller's wPLN (or may be about to). */
export const HELD_STATES = [
	"DEPOSIT_REVIEW",
	"FUNDED",
	"PAYING",
	"PAID",
	"DISPUTED",
	"PAYOUT_READY",
	"PAYOUT_SENT",
];
export const FINAL_STATES = ["COMPLETED", "REFUNDED", "CANCELLED"];

/** Methods that can't be easily reversed after the wPLN is released. */
export const SAFE_METHODS = ["BLIK", "Przelew", "Revolut", "Kryptowaluty"];

/** Transfer limits in grosze. SkillHost doesn't publish its maximum. */
export const LIMITS: Record<string, { min: number; max: number }> = {
	pshost: { min: 1000, max: 100_000 },
	skillhost: { min: 500, max: Number.POSITIVE_INFINITY },
};

export const toGrosze = (value: number) => Math.round(value * 100);

export const formatAmount = (grosze: number) => {
	const value = grosze / 100;
	return Number.isInteger(value) ? String(value) : value.toFixed(2);
};

/** Parses user input such as "50", "50.07" or "50,07". */
export const parseAmount = (input: string): number | null => {
	const match = input.trim().match(/^(\d{1,7})(?:[.,](\d{1,2}))?$/);
	return match
		? Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"))
		: null;
};

export const isEmail = (value: string) =>
	value.length <= 254 && /^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(value);

/** The fee makes every deposit unique, so transfers can be told apart. */
export const MAX_FEE = 15;

/** First free amount of base + 0.01 ... base + MAX_FEE. */
export const pickUniqueAmount = (
	base: number,
	used: Iterable<number>,
): number | null => {
	const taken = new Set(used);
	for (let amount = base + 1; amount <= base + MAX_FEE; amount++) {
		if (!taken.has(amount)) {
			return amount;
		}
	}
	return null;
};

/** Refunds include the fee. */
export const payoutAmount = (deal: {
	payoutTarget: string | null;
	amount: number;
	depositAmount: number;
}) => (deal.payoutTarget === "seller" ? deal.depositAmount : deal.amount);

export const fingerprint = (entry: WalletEntry) =>
	entry.id ?? `pshost|${entry.timestamp}|${entry.amount}|${entry.action}`;

export const newestTimestamp = (entries: WalletEntry[]) =>
	entries.reduce((max, entry) => Math.max(max, entry.timestamp), 0);

export type DepositCheck =
	| { status: "found"; matches: WalletEntry[] }
	| { status: "missing" }
	| { status: "mismatch" };

export const findDeposit = (
	snapshot: WalletSnapshot,
	baseline: { balance: number; at: number },
	amount: number,
	ignored: Set<string>,
): DepositCheck => {
	const recent = snapshot.entries.filter((e) => e.timestamp > baseline.at);
	const change = recent.reduce((sum, entry) => sum + entry.amount, 0);
	if (baseline.balance + change !== snapshot.balance) {
		return { status: "mismatch" };
	}
	const matches = recent.filter(
		(e) => !e.isOther && e.amount === amount && !ignored.has(fingerprint(e)),
	);
	return matches.length ? { status: "found", matches } : { status: "missing" };
};

export const findPayout = (
	entries: WalletEntry[],
	after: number,
	amount: number,
	ignored: Set<string>,
) =>
	entries.find(
		(e) =>
			!e.isOther &&
			e.timestamp > after &&
			e.amount === -amount &&
			!ignored.has(fingerprint(e)),
	);
