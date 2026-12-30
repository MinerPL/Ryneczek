import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	GuildTextBasedChannel,
	User,
} from "discord.js";
import Ryneczek from "#client";
import { archiveTicket } from "#utils/archiveTicket";

/** Archives a sale ticket, asks the buyer for a rating and deletes the channel. */
export async function closeSale(
	client: Ryneczek,
	channel: GuildTextBasedChannel,
	result: { closedBy: string; isDone: boolean; realCount: number },
) {
	const sale = await client.prisma.sales.findFirst({
		where: {
			channelId: channel.id,
		},
		include: {
			offert: true,
		},
	});

	if (!sale) {
		throw new Error("Nie znaleziono sprzedaży dla tego kanału!");
	}

	const archived = await archiveTicket(client, {
		channel,
		sale,
		closedBy: `<@${result.closedBy}> (${result.closedBy})`,
		amount: sale.amount,
	});

	if (!archived) {
		throw new Error("Nie można znaleźć kanału archiwizacji!");
	}

	const buyer: User | null =
		client.users.cache.get(sale.buyerId) ||
		(await client.users.fetch(sale.buyerId).catch(() => null));

	await client.prisma.sales.update({
		where: {
			id: sale.id,
		},
		data: {
			isDone: result.isDone,
			realCount: result.realCount,
			isClosed: true,
		},
	});

	const components = [
		new ActionRowBuilder<ButtonBuilder>().addComponents(
			new ButtonBuilder()
				.setLabel("Oceń transakcję")
				.setStyle(ButtonStyle.Primary)
				.setCustomId(`rate_${sale.id}`),
		),
	];

	if (buyer) {
		await buyer.createDM().catch(() => null);

		await buyer
			.send({
				content: `**Potrzebna twoja opinia!**\n\nOceń swoją transakcję zakupu wPLN u użytkownika <@${sale.offert.userId}>.\n\nKliknij przycisk poniżej, aby ocenić transakcję.`,
				components: components,
			})
			.catch(() => null);
	}

	await channel.delete();
}
