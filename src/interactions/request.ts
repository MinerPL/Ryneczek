import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonInteraction,
	ButtonStyle,
	ContainerBuilder,
	GuildMemberRoleManager,
	MessageFlags,
	TextDisplayBuilder,
} from "discord.js";
import Ryneczek from "#client";
import { findProvider } from "#utils/middleman/hostings";
import { formatAmount, MAX_FEE, SAFE_METHODS } from "#utils/middleman/logic";
import { sendPanel } from "#utils/middleman/panel";
import { DealError } from "#utils/middleman/service";

export async function run(client: Ryneczek, interaction: ButtonInteraction) {
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });

	const sale = await client.prisma.sales.findFirst({
		where: { channelId: interaction.channelId, isClosed: false },
		include: { offert: { include: { hosting: true } } },
	});
	if (!sale) {
		return interaction.editReply("Nie znaleziono sprzedaży dla tego kanału!");
	}

	const allowed =
		[sale.buyerId, sale.offert.userId].includes(interaction.user.id) ||
		(interaction.member.roles as GuildMemberRoleManager).cache.has(
			client.config.admin_role,
		);
	if (!allowed) {
		return interaction.editReply("Nie bierzesz udziału w tej transakcji!");
	}

	const provider = findProvider(sale.offert.hosting);
	const methods = sale.offert.paymentMethod.split(",").map((m) => m.trim());
	const problem = !provider
		? "ten hosting nie jest obsługiwany automatycznie"
		: !methods.some((m) => SAFE_METHODS.includes(m))
			? `automatyczny middleman obsługuje tylko metody: ${SAFE_METHODS.join(", ")}`
			: null;

	if (!provider || problem) {
		await interaction.channel.send({
			components: [
				new TextDisplayBuilder().setContent(`<@&${client.config.admin_role}>`),
				new ContainerBuilder().addTextDisplayComponents(
					new TextDisplayBuilder().setContent(
						`<@${interaction.user.id}> prosi o middlemana, ale ${problem}.\n\n**Nie wysyłajcie żadnych środków**, dopóki administrator nie przejmie tej transakcji.`,
					),
				),
			],
			flags: MessageFlags.IsComponentsV2,
			allowedMentions: { roles: [client.config.admin_role] },
		});
		return interaction.editReply("Administracja została wezwana.");
	}

	const choice = interaction.customId.split("_")[1];
	if (client.middleman.canAutomate(provider) && choice === "middleman") {
		const chargesFee = client.middleman.chargesFee(provider);
		return interaction.editReply({
			content: `## Wybierz middlemana\n🤖 **Automatyczny**: ${
				chargesFee
					? `bot sam sprawdza wpłatę, bez czekania na administratora. Sprzedający dopłaca od 0.01 do ${formatAmount(MAX_FEE)} wPLN. Ta mała opłata utrzymuje działanie systemu i pozwala rozpoznać wpłatę.`
					: "bot szuka wpłaty, a administrator tylko potwierdza nadawcę. Bez opłat."
			}\n👤 **Administrator**: bez opłat, ale trzeba poczekać, aż administrator sprawdzi wpłatę i wyśle wPLN.\n\nW obu przypadkach warunki muszą zaakceptować obie strony.`,
			components: [
				new ActionRowBuilder<ButtonBuilder>().addComponents(
					new ButtonBuilder()
						.setCustomId("request_auto")
						.setLabel("Automatyczny")
						.setEmoji("🤖")
						.setStyle(ButtonStyle.Primary),
					new ButtonBuilder()
						.setCustomId("request_staff")
						.setLabel("Administrator")
						.setEmoji("👤")
						.setStyle(ButtonStyle.Secondary),
				),
			],
		});
	}

	try {
		const deal = await client.middleman.create(
			sale,
			provider,
			interaction.user.id,
			choice === "auto",
		);
		await sendPanel(client, deal);
		await interaction.editReply("Middleman został uruchomiony!");
	} catch (error) {
		if (!(error instanceof DealError)) {
			throw error;
		}
		await interaction.editReply(error.message);
	}
}
