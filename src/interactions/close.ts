import {
	ButtonInteraction,
	CheckboxBuilder,
	GuildMemberRoleManager,
	LabelBuilder,
	MessageFlags,
	ModalBuilder,
	TextInputBuilder,
} from "discord.js";
import { TextInputStyle } from "discord-api-types/v10";
import Ryneczek from "#client";
import { closeSale } from "#utils/closeSale";
import { HELD_STATES } from "#utils/middleman/logic";

export async function run(client: Ryneczek, interaction: ButtonInteraction) {
	try {
		if (
			!(interaction.member.roles as GuildMemberRoleManager).cache.has(
				client.config.admin_role,
			)
		) {
			return interaction.reply({
				content:
					"Nie masz uprawnień do zamknięcia tej sprzedaży! Skontaktuj się z administratorem w celu zamknięcia sprzedaży.",
				flags: MessageFlags.Ephemeral,
			});
		}

		const deal = await client.middleman.active(interaction.channelId);
		if (deal && [...HELD_STATES, "DEPOSIT"].includes(deal.state)) {
			return interaction.reply({
				content: `Nie można zamknąć kanału: transakcja middleman #${deal.id} jest w toku. Najpierw ją zakończ lub anuluj.`,
				flags: MessageFlags.Ephemeral,
			});
		}

		const adminSurvey = new ModalBuilder()
			.addLabelComponents(
				new LabelBuilder()
					.setLabel("Czy transakcja doszła do skutku?")
					.setCheckboxComponent(
						new CheckboxBuilder()
							.setCustomId("transactionOutcome")
							.setDefault(true),
					),
				new LabelBuilder()
					.setLabel("Kwota transakcji (w wPLN)")
					.setTextInputComponent(
						new TextInputBuilder()
							.setCustomId("transactionAmount")
							.setRequired(true)
							.setStyle(TextInputStyle.Short),
					),
			)
			.setCustomId("adminSurveyModal")
			.setTitle("Ankieta dla administratora")
			.toJSON();

		const modal = await client.useModal(interaction, adminSurvey);

		if (!modal) {
			return interaction.reply({
				content: "Wystąpił błąd podczas tworzenia ankiety!",
				flags: MessageFlags.Ephemeral,
			}).catch(() => null);
		}

		await modal.deferReply({ flags: MessageFlags.Ephemeral });

		const transactionStatus = modal.fields
			.getCheckbox("transactionOutcome")
			.valueOf();
		const transactionAmount = modal.fields
			.getTextInputValue("transactionAmount")
			.valueOf();

		const transactionAmountFloat = parseFloat(transactionAmount);

		if (isNaN(transactionAmountFloat) || transactionAmountFloat < 0) {
			return modal.editReply({
				content: "Wprowadzona kwota transakcji jest nieprawidłowa!",
			}).catch(() => null);
		}

		if (!interaction.channel.isTextBased() || interaction.channel.isDMBased()) {
			return modal.editReply({
				content: "Nie można utworzyć transkryptu na tym kanale!",
			}).catch(() => null);
		}

		const started = await client.middleman.active(interaction.channelId);
		if (started && [...HELD_STATES, "DEPOSIT"].includes(started.state)) {
			return modal.editReply({
				content: "Transakcja middleman jest w toku. Nie można zamknąć kanału!",
			});
		}
		if (started) {
			await client.middleman.cancel(started, interaction.user.id);
		}

		await closeSale(client, interaction.channel, {
			closedBy: interaction.user.id,
			isDone: transactionStatus,
			realCount: transactionAmountFloat,
		});
	} catch (e) {
		console.log(e);
		if (interaction.deferred || interaction.replied) {
			return interaction.followUp({
				content: `Wystąpił błąd podczas przetwarzania tej interakcji.\n\n\`\`\`${e.message}\`\`\``,
				flags: MessageFlags.Ephemeral,
			});
		} else {
			return interaction.reply({
				content: `Wystąpił błąd podczas przetwarzania tej interakcji.\n\n\`\`\`${e.message}\`\`\``,
				flags: MessageFlags.Ephemeral,
			});
		}
	}
}
