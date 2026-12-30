import type {
	MiddlemanDeals,
	MiddlemanTransfers,
	Prisma,
	PrismaClient,
} from "#prisma";
import {
	type WalletApi,
	WalletKeyError,
	type WalletSnapshot,
} from "#types/Wallet";
import { HOSTINGS, type Provider } from "#utils/middleman/hostings";
import {
	FINAL_STATES,
	findDeposit,
	findPayout,
	fingerprint,
	formatAmount,
	HELD_STATES,
	isEmail,
	LIMITS,
	MAX_FEE,
	newestTimestamp,
	payoutAmount,
	pickUniqueAmount,
	toGrosze,
} from "#utils/middleman/logic";

const PAYOUT_QUEUED = "PAYOUT_QUEUED";
export const BOT_ACTOR = "bot";
/** A late transfer for a cancelled deal must not fund a new one. */
const AMOUNT_RESERVATION = 7 * 24 * 60 * 60 * 1000;
const DRAFT_LIFETIME = 5 * 60 * 1000;
/** Unconfirmed transfers stop blocking other ones after this time. */
const TRANSFER_LIFETIME: Record<string, number> = {
	pshost: 24 * 60 * 60 * 1000,
	// The link expires after 2 hours.
	skillhost: 3 * 60 * 60 * 1000,
};
/** A new SkillHost transfer cancels the link of the previous one. */
const ONE_AT_A_TIME = ["skillhost"];
export const PAYOUT_RETRY_DELAY = 60 * 60 * 1000;

const hostingName = (provider: string) =>
	HOSTINGS[provider as Provider]?.name ?? provider;

/** An error whose message can be shown to the user. */
export class DealError extends Error {}

type Changes = Prisma.MiddlemanDealsUpdateManyMutationInput;

export type DepositResult =
	| { status: "funded" | "missing" | "mismatch" }
	| { status: "review"; sender: string };

export type PayoutResult =
	{ status: "sent" } | { status: "rejected" | "unclear"; reason: string };

interface SaleInput {
	id: number;
	channelId: string;
	buyerId: string;
	amount: number;
	offert: { userId: string; exchange: number };
}

export default class MiddlemanService {
	private queue: Promise<unknown> = Promise.resolve();

	constructor(
		private readonly prisma: PrismaClient,
		private readonly wallets: Partial<Record<string, WalletApi>>,
		/** Hostings where the fee identifies deposits. */
		private readonly uniqueAmounts: string[],
	) {}

	chargesFee(provider: string) {
		return this.uniqueAmounts.includes(provider);
	}

	/** Whether deals on this hosting can run without staff checking deposits. */
	canAutomate(provider: string) {
		return Boolean(this.wallets[provider]);
	}

	/** Runs wallet and deal-creating operations one at a time. */
	private exclusive<T>(task: () => Promise<T>): Promise<T> {
		const result = this.queue.then(task);
		this.queue = result.catch(() => null);
		return result;
	}

	private async snapshot(provider: string): Promise<WalletSnapshot> {
		const api = this.wallets[provider];
		const name = hostingName(provider);
		if (!api) {
			throw new DealError(`API ${name} nie jest skonfigurowane.`);
		}
		return api.snapshot().catch((error) => {
			console.error(`${name} API error:`, error);
			throw new DealError(
				error instanceof WalletKeyError
					? `${name} odrzucił klucz API bota. Wezwij administrację.`
					: `Nie udało się odczytać danych z ${name}. Spróbuj ponownie za chwilę lub wezwij administrację.`,
			);
		});
	}

	/** Current balance and history, for staff. */
	wallet(provider: string) {
		return this.snapshot(provider);
	}

	get(id: number) {
		return this.prisma.middlemanDeals.findUnique({ where: { id } });
	}

	active(channelId: string) {
		return this.prisma.middlemanDeals.findFirst({
			where: { channelId, state: { notIn: FINAL_STATES } },
		});
	}

	events(dealId: number) {
		return this.prisma.middlemanEvents.findMany({
			where: { dealId },
			orderBy: { id: "asc" },
		});
	}

	log(dealId: number, actorId: string, event: string, details?: string) {
		return this.prisma.middlemanEvents.create({
			data: { dealId, actorId, event, details },
		});
	}

	/** The state check and the change are atomic, so repeated clicks do nothing. */
	async move(
		deal: MiddlemanDeals,
		from: string[],
		to: string,
		actorId: string,
		changes: Changes = {},
		claim?: { fingerprint: string; kind: string },
	): Promise<MiddlemanDeals> {
		return this.prisma.$transaction(async (tx) => {
			const { count } = await tx.middlemanDeals.updateMany({
				where: { id: deal.id, state: { in: from } },
				data: {
					...changes,
					state: to,
					...(FINAL_STATES.includes(to) ? { finishedAt: new Date() } : {}),
				},
			});
			if (count !== 1) {
				throw new DealError("Ta czynność nie jest już dostępna.");
			}
			if (claim) {
				await tx.middlemanClaims.create({
					data: { dealId: deal.id, ...claim },
				});
			}
			await tx.middlemanEvents.create({
				data: {
					dealId: deal.id,
					actorId,
					event: `${deal.state} -> ${to}`,
					details: claim?.fingerprint,
				},
			});
			return tx.middlemanDeals.findUniqueOrThrow({ where: { id: deal.id } });
		});
	}

	create(
		sale: SaleInput,
		provider: string,
		actorId: string,
		automatic: boolean,
	) {
		return this.exclusive(async () => {
			const previous = await this.prisma.middlemanDeals.findFirst({
				where: { saleId: sale.id, state: { not: "CANCELLED" } },
			});
			if (previous) {
				throw new DealError("Middleman został już uruchomiony na tym kanale.");
			}

			const hasApi = this.canAutomate(provider);
			if (automatic && !hasApi) {
				throw new DealError("Automatyczny middleman jest teraz niedostępny.");
			}
			const uniqueAmount = automatic && this.chargesFee(provider);
			const base = toGrosze(sale.amount);
			let depositAmount: number | null = base;

			// Grosze are reserved for the fee, so they always identify one deal.
			if (hasApi && base % 100 !== 0) {
				throw new DealError("Kwota transakcji musi być pełną liczbą wPLN.");
			}

			if (uniqueAmount) {
				const reserved = await this.prisma.middlemanDeals.findMany({
					where: {
						provider,
						depositAmount: { gt: base, lte: base + MAX_FEE },
						OR: [
							{ state: { notIn: FINAL_STATES } },
							{
								state: "CANCELLED",
								baselineAt: { not: null },
								finishedAt: { gt: new Date(Date.now() - AMOUNT_RESERVATION) },
							},
						],
					},
					select: { depositAmount: true },
				});
				depositAmount = pickUniqueAmount(
					base,
					reserved.map((d) => d.depositAmount),
				);
				if (!depositAmount) {
					throw new DealError(
						"Za dużo automatycznych transakcji na tę samą kwotę. Wybierz administratora lub spróbuj później.",
					);
				}
			}

			if (depositAmount <= 0) {
				throw new DealError("Nieprawidłowa kwota transakcji.");
			}
			if (hasApi) {
				// Both the payout and a refund with the fee must be possible.
				this.checkLimits(provider, base);
				this.checkLimits(provider, depositAmount);
			}

			const deal = await this.prisma.middlemanDeals.create({
				data: {
					saleId: sale.id,
					channelId: sale.channelId,
					provider,
					automatic,
					uniqueAmount,
					state: "TERMS",
					sellerId: sale.offert.userId,
					buyerId: sale.buyerId,
					amount: base,
					depositAmount,
					price: toGrosze(sale.amount / sale.offert.exchange),
				},
			});
			await this.prisma.sales.update({
				where: { id: sale.id },
				data: { middleman: true },
			});
			await this.log(deal.id, actorId, "CREATED");
			return deal;
		});
	}

	private checkAccount(provider: string, account: string) {
		if (provider === "pshost" && !isEmail(account)) {
			throw new DealError("Podaj poprawny adres email konta psHost.");
		}
		if (provider === "skillhost" && this.canAutomate(provider)) {
			if (!/^[1-9]\d{0,9}$/.test(account)) {
				throw new DealError(
					"Podaj ID konta SkillHost (same cyfry, widoczne w panelu).",
				);
			}
			if (account === HOSTINGS.skillhost.account) {
				throw new DealError("To jest konto pośrednika. Podaj swoje konto.");
			}
		}
	}

	private checkLimits(provider: string, amount: number) {
		const { min, max } = LIMITS[provider];
		if (amount < min || amount > max) {
			throw new DealError(
				`${hostingName(provider)} pozwala na przelewy od ${formatAmount(min)}${Number.isFinite(max) ? ` do ${formatAmount(max)}` : ""} wPLN (razem z opłatą).`,
			);
		}
	}

	acceptAsBuyer(
		deal: MiddlemanDeals,
		terms: { buyerAccount: string; paymentMethod: string; payerName: string },
	) {
		this.checkAccount(deal.provider, terms.buyerAccount);
		return this.move(deal, ["TERMS"], "SELLER_APPROVAL", deal.buyerId, terms);
	}

	/** Saves the wallet state before the seller learns where to send wPLN. */
	acceptAsSeller(
		deal: MiddlemanDeals,
		terms: { sellerAccount: string; paymentDetails: string },
	) {
		this.checkAccount(deal.provider, terms.sellerAccount);
		if (
			terms.sellerAccount.toLowerCase() === deal.buyerAccount?.toLowerCase()
		) {
			throw new DealError("Konto sprzedającego i kupującego jest takie samo.");
		}
		return this.exclusive(async () => {
			let baseline: Changes = {};
			if (deal.automatic) {
				const { balance, entries } = await this.snapshot(deal.provider);
				baseline = {
					baselineBalance: balance,
					baselineAt: new Date(newestTimestamp(entries)),
				};
			}
			return this.move(deal, ["SELLER_APPROVAL"], "DEPOSIT", deal.sellerId, {
				...terms,
				...baseline,
			});
		});
	}

	private async usedFingerprints() {
		const [claims, transfers] = await Promise.all([
			this.prisma.middlemanClaims.findMany({ select: { fingerprint: true } }),
			this.prisma.middlemanTransfers.findMany({
				where: { fingerprint: { not: null } },
				select: { fingerprint: true },
			}),
		]);
		return new Set([...claims, ...transfers].map((c) => c.fingerprint ?? ""));
	}

	private async lookForDeposit(deal: MiddlemanDeals) {
		const snapshot = await this.snapshot(deal.provider);
		const used = await this.usedFingerprints();
		const rejected = await this.prisma.middlemanEvents.findMany({
			where: { dealId: deal.id, event: "DEPOSIT_REJECTED" },
		});
		return findDeposit(
			snapshot,
			{
				balance: deal.baselineBalance ?? 0,
				at: deal.baselineAt?.getTime() ?? 0,
			},
			deal.depositAmount,
			new Set([...used, ...rejected.map((e) => e.details ?? "")]),
		);
	}

	checkDeposit(deal: MiddlemanDeals): Promise<DepositResult> {
		return this.exclusive(async () => {
			if (!deal.automatic) {
				await this.move(deal, ["DEPOSIT"], "DEPOSIT_REVIEW", deal.sellerId);
				return { status: "review", sender: "sprawdź w panelu hostingu" };
			}
			const check = await this.lookForDeposit(deal);
			if (check.status !== "found") {
				return { status: check.status };
			}
			const [entry] = check.matches;
			// Without unique amounts the sender has to be verified by a person.
			const certain = deal.uniqueAmount && check.matches.length === 1;
			await this.move(
				deal,
				["DEPOSIT"],
				certain ? "FUNDED" : "DEPOSIT_REVIEW",
				deal.sellerId,
				{},
				{ fingerprint: fingerprint(entry), kind: "deposit" },
			);
			return certain
				? { status: "funded" }
				: { status: "review", sender: entry.action };
		});
	}

	async reviewDeposit(deal: MiddlemanDeals, staffId: string, accept: boolean) {
		if (accept) {
			return this.move(deal, ["DEPOSIT_REVIEW"], "FUNDED", staffId);
		}
		return this.exclusive(async () => {
			const moved = await this.move(
				deal,
				["DEPOSIT_REVIEW"],
				"DEPOSIT",
				staffId,
			);
			const claims = await this.prisma.middlemanClaims.findMany({
				where: { dealId: deal.id, kind: "deposit" },
			});
			for (const claim of claims) {
				await this.log(deal.id, staffId, "DEPOSIT_REJECTED", claim.fingerprint);
				await this.prisma.middlemanClaims.delete({ where: { id: claim.id } });
			}
			return moved;
		});
	}

	/** A deal can't be cancelled when its deposit has already arrived. */
	cancel(deal: MiddlemanDeals, actorId: string) {
		return this.exclusive(async () => {
			if (deal.state === "DEPOSIT" && deal.automatic) {
				const check = await this.lookForDeposit(deal);
				if (check.status !== "missing") {
					throw new DealError(
						"Na koncie pośrednika jest wpłata, która może dotyczyć tej transakcji. Kliknij „Wysłałem” lub wezwij administrację.",
					);
				}
			}
			// Only the state that was checked, in case the deal has moved on since.
			const from = ["TERMS", "SELLER_APPROVAL", "DEPOSIT"].filter(
				(state) => state === deal.state,
			);
			return this.move(deal, from, "CANCELLED", actorId);
		});
	}

	queuePayout(
		deal: MiddlemanDeals,
		from: string[],
		target: "buyer" | "seller",
		actorId: string,
	) {
		return this.move(deal, from, "PAYOUT_READY", actorId, {
			payoutTarget: target,
		});
	}

	payoutAccount(deal: MiddlemanDeals) {
		return (
			deal.payoutAccount ??
			(deal.payoutTarget === "seller" ? deal.sellerAccount : deal.buyerAccount)
		);
	}

	private async trySettle(deal: MiddlemanDeals, snapshot: WalletSnapshot) {
		const used = await this.usedFingerprints();
		const entry = findPayout(
			snapshot.entries,
			deal.payoutBaselineAt?.getTime() ?? Number.POSITIVE_INFINITY,
			payoutAmount(deal),
			used,
		);
		return entry
			? this.move(
					deal,
					["PAYOUT_SENT"],
					deal.payoutTarget === "seller" ? "REFUNDED" : "COMPLETED",
					BOT_ACTOR,
					{},
					{ fingerprint: fingerprint(entry), kind: "payout" },
				)
			: null;
	}

	startPayout(
		dealId: number,
		actorId: string,
		retry = false,
	): Promise<PayoutResult> {
		return this.exclusive(async () => {
			let deal = await this.get(dealId);
			const account = deal && this.payoutAccount(deal);
			const api = deal && this.wallets[deal.provider];
			if (!deal || !api || !account) {
				throw new DealError("Tej wypłaty nie można zlecić przez API.");
			}
			const snapshot = await this.snapshot(deal.provider);

			if (deal.state === "PAYOUT_SENT" && retry) {
				if (await this.trySettle(deal, snapshot)) {
					throw new DealError("Ta wypłata została już zrealizowana.");
				}
				const age = Date.now() - (deal.payoutStartedAt?.getTime() ?? 0);
				if (age < PAYOUT_RETRY_DELAY) {
					throw new DealError(
						"Ponowienie jest możliwe godzinę po poprzedniej próbie.",
					);
				}
				deal = await this.move(deal, ["PAYOUT_SENT"], "PAYOUT_READY", actorId);
			}

			const amount = payoutAmount(deal);
			if (snapshot.balance < amount) {
				throw new DealError("Na koncie pośrednika jest za mało środków.");
			}
			if (await this.isBusy(deal.provider, amount)) {
				await this.log(deal.id, BOT_ACTOR, PAYOUT_QUEUED);
				throw new DealError(
					"najpierw musi zakończyć się inny przelew. Ta wypłata ruszy potem automatycznie.",
				);
			}

			// Saved before the request, so a crash can never cause a second transfer.
			const sent = await this.move(
				deal,
				["PAYOUT_READY"],
				"PAYOUT_SENT",
				actorId,
				{
					payoutStartedAt: new Date(),
					payoutBaselineAt:
						deal.payoutBaselineAt ??
						new Date(newestTimestamp(snapshot.entries)),
				},
			);
			const result = await api.transfer(account, amount);
			if (result.status === "rejected") {
				await this.move(sent, ["PAYOUT_SENT"], "PAYOUT_READY", BOT_ACTOR);
			}
			if (result.status !== "sent") {
				await this.log(deal.id, BOT_ACTOR, "PAYOUT_PROBLEM", result.reason);
			}
			return result;
		});
	}

	/** Whether a transfer must wait for one that isn't in the history yet. */
	private async isBusy(provider: string, amount: number) {
		const [deals, transfers] = await Promise.all([
			this.prisma.middlemanDeals.findMany({
				where: { provider, state: "PAYOUT_SENT" },
			}),
			this.prisma.middlemanTransfers.findMany({
				where: { provider, state: "SENT" },
			}),
		]);
		const pending = [
			...deals.map((d) => ({
				amount: payoutAmount(d),
				startedAt: d.payoutStartedAt,
			})),
			...transfers,
		];
		// The history doesn't identify recipients, so equal payouts can't overlap.
		return pending.some(
			(p) =>
				p.amount === amount ||
				(ONE_AT_A_TIME.includes(provider) &&
					Date.now() - (p.startedAt?.getTime() ?? 0) <
						TRANSFER_LIFETIME[provider]),
		);
	}

	/** Prepares a staff transfer; nothing is sent before confirmTransfer. */
	async draftTransfer(
		adminId: string,
		provider: string,
		recipient: string,
		amount: number,
		dealId?: number,
	) {
		if (!this.canAutomate(provider)) {
			throw new DealError("Ten hosting nie ma jeszcze skonfigurowanego API.");
		}
		this.checkAccount(provider, recipient);
		this.checkLimits(provider, amount);
		return this.prisma.middlemanTransfers.create({
			data: { adminId, provider, recipient, amount, dealId },
		});
	}

	/** Each draft can be used once, by the person who created it. */
	confirmTransfer(
		id: number,
		adminId: string,
	): Promise<{
		transfer: MiddlemanTransfers;
		deal?: MiddlemanDeals;
		result?: PayoutResult;
	}> {
		return this.exclusive(async () => {
			const transfer = await this.prisma.middlemanTransfers.findUnique({
				where: { id },
			});
			if (
				!transfer ||
				transfer.adminId !== adminId ||
				transfer.state !== "DRAFT" ||
				transfer.createdAt.getTime() < Date.now() - DRAFT_LIFETIME
			) {
				throw new DealError("To potwierdzenie wygasło. Użyj komendy ponownie.");
			}
			const use = async (
				state: string,
				data: Prisma.MiddlemanTransfersUpdateManyMutationInput = {},
			) => {
				const { count } = await this.prisma.middlemanTransfers.updateMany({
					where: { id, state: "DRAFT" },
					data: { ...data, state },
				});
				if (count !== 1) {
					throw new DealError("Ten przelew został już potwierdzony.");
				}
			};

			if (transfer.dealId) {
				await use("APPLIED");
				const deal = await this.get(transfer.dealId);
				if (!deal || payoutAmount(deal) !== transfer.amount) {
					throw new DealError("Ta transakcja się zmieniła.");
				}
				const updated = await this.move(
					deal,
					["PAYOUT_READY"],
					"PAYOUT_READY",
					adminId,
					{ payoutAccount: transfer.recipient },
				);
				await this.log(
					deal.id,
					adminId,
					"PAYOUT_ACCOUNT_CHANGED",
					transfer.recipient,
				);
				return { transfer, deal: updated };
			}

			const { provider } = transfer;
			const api = this.wallets[provider];
			const { balance, entries } = await this.snapshot(provider);
			const held = await this.heldFunds(provider);
			if (balance - held < transfer.amount) {
				throw new DealError(
					`Za mało wolnych środków. Stan konta: ${formatAmount(balance)} wPLN, z czego ${formatAmount(held)} wPLN jest zarezerwowane dla trwających transakcji i przelewów.`,
				);
			}
			if (await this.isBusy(provider, transfer.amount)) {
				throw new DealError("Najpierw musi zakończyć się inny przelew.");
			}
			await use("SENT", {
				startedAt: new Date(),
				baselineAt: new Date(newestTimestamp(entries)),
			});
			const result = await api.transfer(transfer.recipient, transfer.amount);
			if (result.status === "rejected") {
				await this.prisma.middlemanTransfers.update({
					where: { id },
					data: { state: "REJECTED" },
				});
			}
			return { transfer, result };
		});
	}

	/** wPLN that belongs to unfinished deals or already started transfers. */
	async heldFunds(provider: string) {
		const [deals, transfers] = await Promise.all([
			this.prisma.middlemanDeals.findMany({
				where: { provider, state: { in: HELD_STATES } },
			}),
			this.prisma.middlemanTransfers.findMany({
				where: { provider, state: "SENT" },
			}),
		]);
		return (
			deals.reduce((sum, deal) => sum + deal.depositAmount, 0) +
			transfers.reduce((sum, transfer) => sum + transfer.amount, 0)
		);
	}

	private async settleTransfers(
		transfers: MiddlemanTransfers[],
		snapshot: WalletSnapshot,
	) {
		for (const transfer of transfers) {
			const entry = findPayout(
				snapshot.entries,
				transfer.baselineAt?.getTime() ?? Number.POSITIVE_INFINITY,
				transfer.amount,
				await this.usedFingerprints(),
			);
			const age = Date.now() - (transfer.startedAt?.getTime() ?? 0);
			if (entry || age > TRANSFER_LIFETIME[transfer.provider]) {
				await this.prisma.middlemanTransfers.update({
					where: { id: transfer.id },
					data: entry
						? { state: "COMPLETED", fingerprint: fingerprint(entry) }
						: { state: "EXPIRED" },
				});
			}
		}
	}

	/** The oldest payout that was waiting for another one and can start now. */
	async nextQueuedPayout() {
		const ready = await this.prisma.middlemanDeals.findMany({
			where: { state: "PAYOUT_READY" },
			include: { events: { orderBy: { id: "desc" }, take: 1 } },
			orderBy: { id: "asc" },
		});
		for (const deal of ready) {
			if (
				deal.events[0]?.event === PAYOUT_QUEUED &&
				!(await this.isBusy(deal.provider, payoutAmount(deal)))
			) {
				return deal;
			}
		}
	}

	confirmManualPayout(deal: MiddlemanDeals, staffId: string) {
		return this.move(
			deal,
			["PAYOUT_READY"],
			deal.payoutTarget === "seller" ? "REFUNDED" : "COMPLETED",
			staffId,
		);
	}

	/** Finds payouts confirmed by staff and returns the finished deals. */
	settlePayouts(): Promise<MiddlemanDeals[]> {
		return this.exclusive(async () => {
			const settled: MiddlemanDeals[] = [];
			for (const provider of Object.keys(this.wallets)) {
				const deals = await this.prisma.middlemanDeals.findMany({
					where: { state: "PAYOUT_SENT", provider },
				});
				const transfers = await this.prisma.middlemanTransfers.findMany({
					where: { state: "SENT", provider },
				});
				if (!deals.length && !transfers.length) {
					continue;
				}
				// Already logged; one broken API must not stop the other hosting.
				const snapshot = await this.snapshot(provider).catch(() => null);
				if (!snapshot) {
					continue;
				}
				await this.settleTransfers(transfers, snapshot);
				for (const deal of deals) {
					const done = await this.trySettle(deal, snapshot);
					if (done) {
						settled.push(done);
					}
				}
			}
			return settled;
		});
	}

	/** Finds a staff transfer that matches a confirmation email. */
	async matchTransfer(provider: string, account: string, amount: number) {
		const transfers = await this.prisma.middlemanTransfers.findMany({
			where: { state: "SENT", provider, amount },
		});
		return transfers.find(
			(t) => t.recipient.toLowerCase() === account.toLowerCase(),
		);
	}

	/** Matches a transfer confirmation email with a payout started by the bot. */
	async matchPayout(provider: string, account: string, amount: number) {
		const deals = await this.prisma.middlemanDeals.findMany({
			where: {
				state: "PAYOUT_SENT",
				provider,
			},
		});
		return deals.find(
			(d) =>
				payoutAmount(d) === amount &&
				this.payoutAccount(d)?.toLowerCase() === account.toLowerCase(),
		);
	}
}
