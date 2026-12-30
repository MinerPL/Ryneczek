import { randomUUID } from "node:crypto";
import { fetch } from "undici";
import {
	TransferResult,
	WalletApi,
	WalletEntry,
	WalletKeyError,
	WalletSnapshot,
} from "#types/Wallet";
import { HOSTINGS } from "#utils/middleman/hostings";
import { toGrosze } from "#utils/middleman/logic";

const BASE_URL = "https://api.skillhost.pl/api/v2/account";
const TIMEOUT = 20_000;
const TRANSFER_ACTION = "log.transferWpln";

/** Refusals after which SkillHost has certainly not started a transfer. */
const REJECTIONS: Record<string, string> = {
	invalid_body: "SkillHost odrzucił dane przelewu",
	invalid_amount: "nieprawidłowa kwota",
	amount_too_small: "kwota jest za mała",
	amount_too_large: "kwota jest za duża",
	invalid_recipient: "nieprawidłowe ID odbiorcy",
	insufficient_balance: "za mało środków na koncie",
	transfer_blocked: "SkillHost zablokował przelewy z tego konta",
	funds_on_hold: "część środków jest jeszcze zablokowana przez SkillHost",
	recipient_unavailable:
		"konto odbiorcy nie istnieje lub nie może otrzymywać przelewów",
	self_transfer: "odbiorcą jest konto pośrednika",
	recipient_vat_rate:
		"odbiorca ma niższą stawkę VAT i nie może otrzymać tych środków, potrzebne jest inne konto",
	idempotency_unavailable: "SkillHost jest chwilowo niedostępny",
	confirmation_email_failed: "SkillHost nie mógł wysłać maila z linkiem",
};

/** SkillHost expects "ID TOKEN"; the ID may be left out of the config. */
export const authorization = (key: string) => {
	const value = key.trim().replace(/\s+/g, " ");
	return value.includes(" ") ? value : `${HOSTINGS.skillhost.account} ${value}`;
};

export const parseTransactions = (transactions: unknown): WalletEntry[] => {
	if (!Array.isArray(transactions)) {
		throw new Error("Unexpected SkillHost history response");
	}
	const seen = new Map<number, number>();
	return transactions
		.map((item) => {
			const time = Date.parse(item?.time);
			if (
				!Number.isInteger(item?.id) ||
				typeof item.value !== "number" ||
				Number.isNaN(time)
			) {
				throw new Error("Unexpected SkillHost history entry");
			}
			return { ...item, time };
		})
		.sort((a, b) => a.id - b.id)
		.map(({ id, value, description, time }) => {
			// Times have whole seconds, so the ID order separates equal ones.
			const rank = seen.get(time) ?? 0;
			seen.set(time, rank + 1);
			const isOther = description !== TRANSFER_ACTION;
			return {
				id: `skillhost|${id}`,
				timestamp: time + rank,
				action: `${isOther ? (description ?? "Inna operacja") : "Transfer wPLN"} (ID ${id})`,
				amount: toGrosze(value),
				isOther,
			};
		});
};

export const transferResult = (
	status: number,
	body: { code?: string; min?: number; max?: number; available?: number },
): TransferResult => {
	if (status === 202) {
		return { status: "sent" };
	}
	if (status === 401) {
		return {
			status: "rejected",
			reason:
				"klucz API jest nieprawidłowy lub nie ma uprawnienia walletTransfer",
		};
	}
	if (status === 429) {
		return {
			status: "rejected",
			reason: "przekroczono limit 10 przelewów na godzinę",
		};
	}
	const reason = Object.hasOwn(REJECTIONS, body.code ?? "")
		? REJECTIONS[body.code]
		: undefined;
	if (!reason) {
		return { status: "unclear", reason: `kod HTTP ${status}` };
	}
	const limits = [
		["min.", body.min],
		["maks.", body.max],
		["dostępne", body.available],
	]
		.filter(([, value]) => typeof value === "number")
		.map(([label, value]) => `${label} ${value} wPLN`);
	return {
		status: "rejected",
		reason: limits.length ? `${reason} (${limits.join(", ")})` : reason,
	};
};

export default class SkillHostApi implements WalletApi {
	constructor(private readonly key: string) {}

	private async get(path: string) {
		const response = await fetch(`${BASE_URL}${path}`, {
			headers: {
				Authorization: authorization(this.key),
				Accept: "application/json",
			},
			redirect: "error",
			signal: AbortSignal.timeout(TIMEOUT),
		});
		if (!response.ok) {
			await response.body?.cancel();
			if (response.status === 401) {
				throw new WalletKeyError("SkillHost rejected the API key");
			}
			throw new Error(`SkillHost API ${path} returned ${response.status}`);
		}
		return (await response.json()) as Record<string, unknown>;
	}

	async snapshot(): Promise<WalletSnapshot> {
		const { balance } = await this.get("/balance");
		const { transactions } = await this.get("/wallet/transactions?perPage=200");
		if (typeof balance !== "number") {
			throw new Error("Unexpected SkillHost balance response");
		}
		return {
			balance: toGrosze(balance),
			entries: parseTransactions(transactions),
		};
	}

	async transfer(recipient: string, amount: number): Promise<TransferResult> {
		try {
			const response = await fetch(`${BASE_URL}/wallet/transfers`, {
				method: "POST",
				headers: {
					Authorization: authorization(this.key),
					Accept: "application/json",
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					recipientId: Number(recipient),
					amount: amount / 100,
					idempotencyKey: randomUUID(),
				}),
				redirect: "error",
				signal: AbortSignal.timeout(TIMEOUT),
			});
			const body = await response.json().catch(() => null);
			return transferResult(response.status, body ?? {});
		} catch {
			return { status: "unclear", reason: "brak odpowiedzi ze SkillHost" };
		}
	}
}
