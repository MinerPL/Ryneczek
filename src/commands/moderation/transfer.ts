import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	ChatInputCommandInteraction,
	GuildMember,
	MessageFlags,
	PermissionFlagsBits,
	SlashCommandBuilder,
} from "discord.js";
import Ryneczek from "#client";
import { HOSTING_CHOICES, HOSTINGS, Provider } from "#utils/middleman/hostings";
import { formatAmount, payoutAmount, toGrosze } from "#utils/middleman/logic";
import { code, sendPanel } from "#utils/middleman/panel";
import { DealError } from "#utils/middleman/service";

export const data = {
	...new SlashCommandBuilder()
		.setName("transfer")
		.setDescription("Wysyła wPLN z konta middleman")
		.setContexts(0)
		.addStringOption((option) =>
			option
				.setName("hosting")
				.setDescription("Hosting, na którym odbywa się transakcja")
				.setRequired(true)
				.addChoices(...HOSTING_CHOICES),
		)
		.addNumberOption((option) =>
			option
				.setName("amount")
				.setDescription("Kwota wPLN do wysłania")
				.setMinValue(0.01)
				.setRequired(true),
		)
		.addStringOption((option) =>
			option
				.setName("recipient")
				.setDescription(
					"Email lub ID odbiorcy. Puste = konto z transakcji na tym kanale",
				)
				.setMaxLength(100),
		)
		.addBooleanOption((option) =>
			option
				.setName("retry")
				.setDescription("Ponów zlecony przelew, którego link wygasł"),
		)
		.setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
		.toJSON(),
};

export async function run(
	client: Ryneczek,
	interaction: ChatInputCommandInteraction,
) {
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });

	if (
		!(interaction.member as GuildMember).roles.cache.has(
			client.config.admin_role,
		)
	) {
		return interaction.editReply("Nie masz uprawnień do tej komendy!");
	}

	const deal = await client.middleman.active(interaction.channelId);
	const recipient = interaction.options.getString("recipient")?.trim();
	if (!deal) {
		return recipient
			? askForConfirmation(client, interaction, recipient)
			: interaction.editReply(
					"Na tym kanale nie ma aktywnej transakcji middleman. Podaj odbiorcę w opcji `recipient`!",
				);
	}
	if ([deal.buyerId, deal.sellerId].includes(interaction.user.id)) {
		return interaction.editReply("Nie możesz wypłacać z własnej transakcji!");
	}
	if (interaction.options.getString("hosting", true) !== deal.provider) {
		return interaction.editReply("Ta transakcja dotyczy innego hostingu!");
	}
	const retry = interaction.options.getBoolean("retry") ?? false;
	if (deal.state === "PAYOUT_SENT" && !retry) {
		return interaction.editReply("Ten przelew został już zlecony!");
	}
	if (!["PAYOUT_READY", "PAYOUT_SENT"].includes(deal.state)) {
		return interaction.editReply("Ta transakcja nie czeka na wypłatę!");
	}
	if (
		toGrosze(interaction.options.getNumber("amount", true)) !==
		payoutAmount(deal)
	) {
		return interaction.editReply(
			`Kwota musi wynosić dokładnie ${formatAmount(payoutAmount(deal))} wPLN!`,
		);
	}

	if (!client.middleman.canAutomate(deal.provider)) {
		return interaction.editReply(
			"Ten hosting nie ma jeszcze API. Wyślij środki w panelu i kliknij „Wypłacono ręcznie”.",
		);
	}

	if (recipient) {
		return deal.state === "PAYOUT_READY"
			? askForConfirmation(client, interaction, recipient, deal.id)
			: interaction.editReply(
					"Przelew na konto z transakcji został już zlecony. Nie można zmienić odbiorcy!",
				);
	}

	try {
		const result = await client.middleman.startPayout(
			deal.id,
			interaction.user.id,
			retry,
		);
		await sendPanel(client, await client.middleman.get(deal.id));
		await interaction.editReply(
			result.status === "sent"
				? "Przelew zlecony! Potwierdź go linkiem z kanału powiadomień."
				: result.status === "rejected"
					? `Przelew odrzucony: ${result.reason}.`
					: `Nie wiadomo, czy przelew został zlecony (${result.reason}). **Nie wysyłaj go ręcznie**, najpierw sprawdź maile i historię ${HOSTINGS[deal.provider as Provider].name}.`,
		);
	} catch (error) {
		if (!(error instanceof DealError)) {
			throw error;
		}
		await interaction.editReply(error.message);
	}
}

async function askForConfirmation(
	client: Ryneczek,
	interaction: ChatInputCommandInteraction,
	recipient: string,
	dealId?: number,
) {
	const hosting = interaction.options.getString("hosting", true) as Provider;
	try {
		const draft = await client.middleman.draftTransfer(
			interaction.user.id,
			hosting,
			recipient,
			toGrosze(interaction.options.getNumber("amount", true)),
			dealId,
		);
		await interaction.editReply({
			content: `## Potwierdź przelew\n**Hosting:** ${HOSTINGS[hosting].name}\n**Kwota:** ${formatAmount(draft.amount)} wPLN\n**Odbiorca:** ${code(recipient)}\n\n${dealId ? `⚠️ To **zmieni konto wypłaty** transakcji #${dealId}. Informacja o zmianie pojawi się na tym kanale.` : "To przelew **niezwiązany z żadną transakcją**."}\nSprawdź odbiorcę dokładnie. Potwierdzenie wygaśnie za 5 minut.`,
			components: [
				new ActionRowBuilder<ButtonBuilder>().addComponents(
					new ButtonBuilder()
						.setCustomId(`transfer_${draft.id}`)
						.setLabel("Tak, wyślij")
						.setStyle(ButtonStyle.Danger),
				),
			],
		});
	} catch (error) {
		if (!(error instanceof DealError)) {
			throw error;
		}
		await interaction.editReply(error.message);
	}
}
