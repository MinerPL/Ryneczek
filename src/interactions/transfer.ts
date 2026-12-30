import {
	ButtonInteraction,
	GuildMemberRoleManager,
	MessageFlags,
	TextChannel,
} from "discord.js";
import Ryneczek from "#client";
import { startPayout } from "#utils/middleman/flow";
import { HOSTINGS, Provider } from "#utils/middleman/hostings";
import { formatAmount } from "#utils/middleman/logic";
import { code, dealChannel } from "#utils/middleman/panel";
import { DealError } from "#utils/middleman/service";

/** Confirms a transfer prepared with /transfer recipient. */
export async function run(client: Ryneczek, interaction: ButtonInteraction) {
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });

	if (
		!(interaction.member.roles as GuildMemberRoleManager).cache.has(
			client.config.admin_role,
		)
	) {
		return interaction.editReply("Nie masz uprawnień do tej czynności!");
	}

	try {
		const { transfer, deal, result } = await client.middleman.confirmTransfer(
			Number(interaction.customId.split("_")[1]) || 0,
			interaction.user.id,
		);

		if (deal) {
			await (await dealChannel(client, deal))?.send({
				content: `⚠️ <@${interaction.user.id}> zmienił(a) konto wypłaty transakcji #${deal.id} na ||${code(transfer.recipient)}||.`,
			});
			await startPayout(client, deal, interaction.user.id);
			return interaction.editReply(
				"Konto zmienione, wypłata przekazana dalej.",
			);
		}

		const problem = result.status === "sent" ? "" : ` ⚠️ ${result.reason}`;
		await (
			client.channels.cache.get(client.config.notify_channel) as TextChannel
		)?.send({
			content: `💸 <@${interaction.user.id}> zleca przelew **${formatAmount(transfer.amount)} wPLN** (${HOSTINGS[transfer.provider as Provider].name}) do ${code(transfer.recipient)}.${problem}`,
		});
		await interaction.editReply(
			result.status === "sent"
				? "Przelew zlecony! Potwierdź go linkiem z kanału powiadomień."
				: result.status === "rejected"
					? `Przelew odrzucony: ${result.reason}.`
					: `Nie wiadomo, czy przelew został zlecony (${result.reason}). **Nie ponawiaj go**, najpierw sprawdź maile i historię ${HOSTINGS[transfer.provider as Provider].name}.`,
		);
	} catch (error) {
		if (!(error instanceof DealError)) {
			throw error;
		}
		await interaction.editReply(error.message);
	}
}
