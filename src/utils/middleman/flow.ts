import Ryneczek from "#client";
import type { MiddlemanDeals } from "#prisma";
import { closeSale } from "#utils/closeSale";
import { dealChannel, sendPanel } from "#utils/middleman/panel";
import { BOT_ACTOR, DealError } from "#utils/middleman/service";

const SELLER_TIMEOUT = 12 * 60 * 60 * 1000;
const CLOSE_DELAY = 10 * 60 * 1000;
const INTERVAL = 60 * 1000;

/** Starts a queued payout, or leaves it for staff if that is not possible. */
export async function payout(client: Ryneczek, deal: MiddlemanDeals) {
	if (!deal.automatic) {
		return sendPanel(client, deal);
	}
	await startPayout(client, deal);
}

export async function startPayout(
	client: Ryneczek,
	deal: MiddlemanDeals,
	actorId = BOT_ACTOR,
) {
	let problem: string | undefined;
	try {
		const result = await client.middleman.startPayout(deal.id, actorId);
		if (result.status !== "sent") {
			problem = result.reason;
		}
	} catch (error) {
		if (!(error instanceof DealError)) {
			throw error;
		}
		problem = error.message;
	}
	if (problem) {
		await (await dealChannel(client, deal))?.send({
			content: `⚠️ Wypłata #${deal.id}: ${problem}`,
		});
	}
	await sendPanel(client, await client.middleman.get(deal.id));
}

/**
 * Decides whether a banned user's ticket must stay open. Deals without wPLN are
 * cancelled, the others are frozen or left for staff.
 */
export async function keepTicketOnBan(
	client: Ryneczek,
	saleId: number,
	userId: string,
): Promise<boolean> {
	const { middleman } = client;
	let deal = await client.prisma.middlemanDeals.findFirst({
		where: { saleId, state: { not: "CANCELLED" } },
	});
	if (!deal) {
		return false;
	}
	// The watcher closes these tickets with the correct result.
	if (["COMPLETED", "REFUNDED"].includes(deal.state)) {
		return true;
	}

	const early = ["TERMS", "SELLER_APPROVAL"].includes(deal.state);
	try {
		if (early) {
			await middleman.cancel(deal, BOT_ACTOR);
			return false;
		}
		if (["FUNDED", "PAYING", "PAID"].includes(deal.state)) {
			deal = await middleman.move(deal, [deal.state], "DISPUTED", BOT_ACTOR);
			await sendPanel(client, deal);
		}
	} catch (error) {
		// Someone changed the deal in the meantime, so staff have to check it.
		if (!(error instanceof DealError)) {
			throw error;
		}
	}
	await (await dealChannel(client, deal))?.send({
		content: `⚠️ <@&${client.config.admin_role}> Użytkownik <@${userId}> został zbanowany w trakcie transakcji middleman #${deal.id}. **Nie wysyłajcie mu żadnych pieniędzy ani wPLN.** Kanał zostaje otwarty, dopóki administracja nie zakończy transakcji.`,
		allowedMentions: {
			roles: [client.config.admin_role],
			users: [deal.buyerId, deal.sellerId],
		},
	});
	return true;
}

async function tick(client: Ryneczek) {
	for (const deal of await client.middleman.settlePayouts()) {
		await sendPanel(client, deal);
	}

	const queued = await client.middleman.nextQueuedPayout();
	if (queued) {
		await startPayout(client, queued);
	}

	const silent = await client.prisma.middlemanDeals.findMany({
		where: {
			state: "PAID",
			paidAt: { lt: new Date(Date.now() - SELLER_TIMEOUT) },
		},
	});
	for (const deal of silent) {
		await sendPanel(
			client,
			await client.middleman.move(deal, ["PAID"], "DISPUTED", BOT_ACTOR),
		);
	}

	const finished = await client.prisma.middlemanDeals.findMany({
		where: {
			state: { in: ["COMPLETED", "REFUNDED"] },
			finishedAt: { lt: new Date(Date.now() - CLOSE_DELAY) },
			sale: { isClosed: false },
		},
	});
	for (const deal of finished) {
		const channel = await dealChannel(client, deal);
		if (channel) {
			await closeSale(client, channel, {
				closedBy: client.user.id,
				isDone: deal.state === "COMPLETED",
				realCount: deal.state === "COMPLETED" ? deal.amount / 100 : 0,
			});
		}
	}
}

export function startMiddlemanWatcher(client: Ryneczek) {
	let running = false;
	setInterval(async () => {
		if (running) {
			return;
		}
		running = true;
		try {
			await tick(client);
		} catch (error) {
			console.error("Middleman watcher error:", error);
		} finally {
			running = false;
		}
	}, INTERVAL);
}
