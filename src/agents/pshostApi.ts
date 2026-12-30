import { fetch } from "undici";
import type { TransferResult, WalletApi, WalletSnapshot } from "#types/Wallet";
import { toGrosze } from "#utils/middleman/logic";

const BASE_URL = "https://panel.pshost.pl/api";
const TIMEOUT = 20_000;

const REJECTIONS: Record<number, string> = {
	400: "psHost odrzucił dane przelewu",
	401: "klucz API jest nieprawidłowy",
	402: "za mało środków na koncie",
	403: "psHost wymaga dodatkowego potwierdzenia (2FA)",
	404: "nie znaleziono konta odbiorcy",
	409: "za dużo oczekujących przelewów",
	429: "przekroczono limit zapytań",
};

export default class PsHostApi implements WalletApi {
	constructor(private readonly key: string) {}

	private async get(path: string): Promise<unknown> {
		const response = await fetch(`${BASE_URL}${path}`, {
			headers: { Authorization: this.key, Accept: "application/json" },
			redirect: "error",
			signal: AbortSignal.timeout(TIMEOUT),
		});
		if (!response.ok) {
			throw new Error(`psHost API ${path} returned ${response.status}`);
		}
		return ((await response.json()) as { data: unknown }).data;
	}

	async snapshot(): Promise<WalletSnapshot> {
		const user = (await this.get("/user")) as { balance?: unknown };
		const history = await this.get("/wallet/history");
		if (typeof user?.balance !== "number" || !Array.isArray(history)) {
			throw new Error("Unexpected psHost API response");
		}
		return {
			balance: toGrosze(user.balance),
			entries: history.map((entry) => {
				if (
					typeof entry?.createdTimestamp !== "number" ||
					typeof entry.action !== "string" ||
					typeof entry.amount !== "number"
				) {
					throw new Error("Unexpected psHost history entry");
				}
				return {
					timestamp: entry.createdTimestamp,
					action: entry.action,
					amount: toGrosze(entry.amount),
				};
			}),
		};
	}

	async transfer(
		recipientEmail: string,
		amount: number,
	): Promise<TransferResult> {
		try {
			const response = await fetch(`${BASE_URL}/wallet/transfer`, {
				method: "POST",
				headers: {
					Authorization: this.key,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ recipientEmail, amount: amount / 100 }),
				redirect: "error",
				signal: AbortSignal.timeout(TIMEOUT),
			});
			await response.body?.cancel();
			if (response.ok) {
				return { status: "sent" };
			}
			const reason = REJECTIONS[response.status];
			return reason
				? { status: "rejected", reason }
				: { status: "unclear", reason: `kod HTTP ${response.status}` };
		} catch {
			return { status: "unclear", reason: "brak odpowiedzi z psHost" };
		}
	}
}
