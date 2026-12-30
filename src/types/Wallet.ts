export interface WalletEntry {
	/** Unique transaction ID, when the hosting provides one. */
	id?: string;
	timestamp: number;
	action: string;
	/** Grosze; negative for outgoing transfers. */
	amount: number;
	/** Set for payments and other entries that are not transfers. */
	isOther?: boolean;
}

export interface WalletSnapshot {
	balance: number;
	entries: WalletEntry[];
}

export type TransferResult =
	| { status: "sent" }
	| { status: "rejected"; reason: string }
	| { status: "unclear"; reason: string };

export interface WalletApi {
	snapshot(): Promise<WalletSnapshot>;
	/** Never retry an "unclear" result automatically: the transfer may exist. */
	transfer(recipient: string, amount: number): Promise<TransferResult>;
}

export class WalletKeyError extends Error {}
