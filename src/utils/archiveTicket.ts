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

interface ArchiveTicketProps {
	channel: GuildTextBasedChannel;
	sale: {
		id: number;
		buyerId: string;
		paymentMethod?: string | null;
		offert: {
			id: number;
			userId: string;
			hostingId: number;
			paymentMethod: string;
		};
	};
	closedBy: string;
	amount: number;
}

/** Sends the ticket transcript to the archive. Returns false if there is no archive channel. */
export async function archiveTicket(
	client: Ryneczek,
	{ channel, sale, closedBy, amount }: ArchiveTicketProps,
): Promise<boolean> {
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
		return false;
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
						`# Dodatkowe informacje\n**Zamknięte przez:** ${closedBy}\n**Hosting:** ${hostingInfo}\n**Metoda płatności:** ${paymentMethod}\n**Kwota:** ${amount}`,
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

	return true;
}
