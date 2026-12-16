import { GuildTextBasedChannel, RESTJSONErrorCodes } from "discord.js";
import Ryneczek from "#client";
import { archiveTicket } from "#utils/archiveTicket";

export type RemovalReason = "ban" | "leave";

const reasonText: Record<RemovalReason, string> = {
	ban: "został zbanowany na serwerze",
	leave: "opuścił serwer",
};

/** Removes the offers and closes the tickets of a user who was banned or left. */
export async function closeUserDeals(
	client: Ryneczek,
	userId: string,
	reason: RemovalReason,
) {
	// Offers go first, so nobody opens a new ticket while the old ones are being closed
	await removeOffers(client, userId);
	await closeTickets(client, userId, reason);
}

async function removeOffers(client: Ryneczek, userId: string) {
	const offers = await client.prisma.offerts.findMany({
		where: {
			userId,
			sold: false,
		},
	});

	for (const offer of offers) {
		try {
			await client.prisma.offerts.update({
				where: { id: offer.id },
				data: { sold: true },
			});

			// Archived threads are not cached, so fetch
			const channel = await client.channels.fetch(offer.channelId);

			if (channel?.isThread()) {
				await channel.delete();
			} else if (channel?.isTextBased()) {
				await channel.messages.delete(offer.messageId);
			}
		} catch (e) {
			console.error(`Failed to remove offer ${offer.id}:`, e);
		}
	}
}

async function closeTickets(
	client: Ryneczek,
	userId: string,
	reason: RemovalReason,
) {
	const sales = await client.prisma.sales.findMany({
		where: {
			isClosed: false,
			OR: [{ buyerId: userId }, { offert: { userId } }],
		},
		include: {
			offert: {
				include: { hosting: true },
			},
		},
	});
	// The mention alone shows as unknown user once they share no server
	const user = await client.users.fetch(userId).catch(() => null);
	const userInfo = user
		? `**${user.username}** (<@${userId}>)`
		: `<@${userId}>`;

	for (const sale of sales) {
		try {
			// Claim the ticket, so that it is never processed twice
			const { count } = await client.prisma.sales.updateMany({
				where: { id: sale.id, isClosed: false },
				data: { isClosed: true, isDone: false, realCount: 0 },
			});

			if (!count) {
				continue;
			}

			let channel: GuildTextBasedChannel | null = null;
			try {
				channel = (await client.channels.fetch(
					sale.channelId,
				)) as GuildTextBasedChannel;
			} catch (e) {
				// Channel was removed by hand long ago, there is nothing to notify about
				if (e.code === RESTJSONErrorCodes.UnknownChannel) {
					continue;
				}
				console.error(`Failed to fetch ticket ${sale.id}:`, e);
			}

			const otherId =
				sale.buyerId === userId ? sale.offert.userId : sale.buyerId;
			const other = await client.users.fetch(otherId).catch(() => null);

			await other
				?.send({
					content: `**Twój ticket został zamknięty**\n\nUżytkownik ${userInfo}, z którym prowadziłeś transakcję (**${sale.offert.hosting.name}**, ${sale.amount} wPLN), ${reasonText[reason]}. Nie wysyłaj mu żadnych pieniędzy ani wPLN.\n\nJeżeli zdążyłeś już coś wysłać, skontaktuj się z administracją.`,
				})
				.catch(() => null);

			if (!channel) {
				continue;
			}

			// The channel is only deleted once the transcript is safe, as it may be evidence
			const archived = await archiveTicket(client, {
				channel,
				sale,
				closedBy: `Automatycznie, użytkownik <@${userId}> ${reasonText[reason]}`,
				amount: 0,
			});

			if (archived) {
				await channel.delete();
			} else {
				console.error(
					`Ticket archive channel not found, keeping ticket ${sale.id}`,
				);
			}
		} catch (e) {
			console.error(`Failed to close ticket ${sale.id}:`, e);
		}
	}
}
