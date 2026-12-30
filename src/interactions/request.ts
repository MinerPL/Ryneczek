import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonInteraction,
	ButtonStyle,
	ComponentType,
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

/** Hostings without an API: an administrator does everything by hand. */
async function requestManual(
	client: Ryneczek,
	interaction: ButtonInteraction,
	saleId: number,
) {
	await interaction.channel.send({
		components: [
			new TextDisplayBuilder().setContent(`<@&${client.config.admin_role}>`),
			new ContainerBuilder().addTextDisplayComponents(
				new TextDisplayBuilder().setContent(
					`<@${interaction.user.id}> chciałby przeprowadzić tę transakcję za pośrednictwem tzw. middlemana!\n\n**Proces zakupu**\n1. Obie strony potwierdzają chęć dokonania transakcji.\n2. Do zgłoszenia przypisywany jest administrator, który będzie pośredniczył płatność.\n3. Sprzedający przelewa środki na __konto podane przez administratora na tym kanale__.\n4. Po potwierdzeniu przez administratora, kupujący dokonuje płatności __bezpośrednio do sprzedawcy__.\n5. Sprzedawca potwierdza otrzymanie środków.\n6. Administrator przelewa środki na konto kupującego.\n\nJeżeli którakolwiek ze stron nie zgadza się na ten sposób przeprowadzenia płatności, należy zamknąć zgłoszenie.\n\n**Usługa Middleman jest w pełni darmowa!**`,
				),
			),
		],
		flags: MessageFlags.IsComponentsV2,
		allowedMentions: { roles: [client.config.admin_role] },
	});
	await client.prisma.sales.update({
		where: { id: saleId },
		data: { middleman: true },
	});

	// Staff should be called once, so the button is turned off.
	const components = interaction.message.components.map((c) => c.toJSON());
	for (const container of components) {
		if (container.type !== ComponentType.Container) {
			continue;
		}
		for (const row of container.components) {
			if (row.type !== ComponentType.ActionRow) {
				continue;
			}
			for (const button of row.components) {
				if (
					"custom_id" in button &&
					button.custom_id === interaction.customId
				) {
					button.disabled = true;
				}
			}
		}
	}
	await interaction.message.edit({ components }).catch(() => null);
	return interaction.editReply("Administracja została wezwana.");
}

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

	if (await client.middleman.active(sale.channelId)) {
		return interaction.editReply(
			"Middleman został już uruchomiony na tym kanale.",
		);
	}

	const provider = findProvider(sale.offert.hosting);
	if (!provider || !client.middleman.canAutomate(provider)) {
		return requestManual(client, interaction, sale.id);
	}

	const methods = sale.offert.paymentMethod.split(",").map((m) => m.trim());
	if (!methods.some((m) => SAFE_METHODS.includes(m))) {
		await interaction.channel.send({
			components: [
				new TextDisplayBuilder().setContent(`<@&${client.config.admin_role}>`),
				new ContainerBuilder().addTextDisplayComponents(
					new TextDisplayBuilder().setContent(
						`<@${interaction.user.id}> prosi o middlemana, ale automatyczny middleman obsługuje tylko metody: ${SAFE_METHODS.join(", ")}.\n\n**Nie wysyłajcie żadnych środków**, dopóki administrator nie przejmie tej transakcji.`,
					),
				),
			],
			flags: MessageFlags.IsComponentsV2,
			allowedMentions: { roles: [client.config.admin_role] },
		});
		return interaction.editReply("Administracja została wezwana.");
	}

	const choice = interaction.customId.split("_")[1];
	if (choice === "middleman") {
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
