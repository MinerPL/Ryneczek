import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	ContainerBuilder,
	FileBuilder,
	GuildTextBasedChannel,
	MessageFlags,
	SeparatorBuilder,
	SeparatorSpacingSize,
	TextDisplayBuilder,
	User,
} from "discord.js";
import { createTranscript, ExportReturnType } from "discord-html-transcripts";
import Ryneczek from "#client";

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

	const transcriptFilename = `${sale.id}-${sale.offert.id}-${sale.offert.userId}-${sale.buyerId}.html`;

	// @ts-expect-error
	const transcript = await createTranscript(channel, {
		returnType: ExportReturnType.Attachment,
		filename: transcriptFilename,
	});

	const archiveChannel = client.channels.cache.get(
		client.config.ticket_archive,
	) as GuildTextBasedChannel;

	if (!archiveChannel) {
		throw new Error("Nie można znaleźć kanału archiwizacji!");
	}

	const hosting = await client.prisma.hostings.findFirst({
		where: {
			id: sale.offert.hostingId,
		},
	});

	const seller: User | null =
		client.users.cache.get(sale.offert.userId) ||
		(await client.users.fetch(sale.offert.userId).catch(() => null));
	const buyer: User | null =
		client.users.cache.get(sale.buyerId) ||
		(await client.users.fetch(sale.buyerId).catch(() => null));

	const sellerInfo = seller
		? `${seller.username} (<@${seller.id}>, ${seller.id})`
		: `Nie znaleziono użytkownika (<@${sale.offert.userId}>, ${sale.offert.userId})`;
	const buyerInfo = buyer
		? `${buyer.username} (<@${buyer.id}>, ${buyer.id})`
		: `Nie znaleziono użytkownika (<@${sale.buyerId}>, ${sale.buyerId})`;
	const hostingInfo = hosting?.name ?? `ID ${sale.offert.hostingId}`;
	const paymentMethod =
		sale.paymentMethod || sale.offert.paymentMethod || "Brak";

	await archiveChannel.send({
		flags: [MessageFlags.IsComponentsV2],
		files: [transcript],
		components: [
			new ContainerBuilder()
				.addTextDisplayComponents(
					new TextDisplayBuilder().setContent(
						`# Sprzedawca\nKonto: ${sellerInfo}`,
					),
				)
				.addSeparatorComponents(
					new SeparatorBuilder()
						.setSpacing(SeparatorSpacingSize.Small)
						.setDivider(true),
				)
				.addTextDisplayComponents(
					new TextDisplayBuilder().setContent(
						`# Kupujący\nKonto: ${buyerInfo}`,
					),
				)
				.addSeparatorComponents(
					new SeparatorBuilder()
						.setSpacing(SeparatorSpacingSize.Small)
						.setDivider(true),
				)
				.addTextDisplayComponents(
					new TextDisplayBuilder().setContent(
						`# Dodatkowe informacje\n**Zamknięte przez:** <@${result.closedBy}> (${result.closedBy})\n**Hosting:** ${hostingInfo}\n**Metoda płatności:** ${paymentMethod}\n**Kwota:** ${sale.amount}`,
					),
				)
				.addSeparatorComponents(
					new SeparatorBuilder()
						.setSpacing(SeparatorSpacingSize.Small)
						.setDivider(true),
				)
				.addTextDisplayComponents(
					new TextDisplayBuilder().setContent("# Transkrypcja"),
				)
				.addFileComponents(
					new FileBuilder().setURL(`attachment://${transcriptFilename}`),
				),
			new ActionRowBuilder<ButtonBuilder>().addComponents(
				new ButtonBuilder()
					.setLabel("Stwórz zgłoszenie")
					.setStyle(ButtonStyle.Danger)
					.setCustomId(`report_create_${sale.offert.userId}_${sale.buyerId}`),
			),
		],
	});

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
