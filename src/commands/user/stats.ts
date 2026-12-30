import {
	ChatInputCommandInteraction,
	ContainerBuilder,
	MessageFlags,
	SlashCommandBuilder,
	TextDisplayBuilder,
} from "discord.js";
import Ryneczek from "#client";
import { formatAmount, toGrosze } from "#utils/middleman/logic";

export const data = {
	...new SlashCommandBuilder()
		.setName("stats")
		.setDescription("Pokazuje, ile wPLN udało Ci się sprzedać i kupić")
		.setContexts(0)
		.toJSON(),
};

export async function run(
	client: Ryneczek,
	interaction: ChatInputCommandInteraction,
) {
	const userId = interaction.user.id;
	// Tickets closed before 11.07.2026 have no final amount, so they don't prove a sale
	const completed = { isDone: true, realCount: { gt: 0 } };

	const [sold, bought] = await Promise.all(
		[{ offert: { userId } }, { buyerId: userId }].map((side) =>
			client.prisma.sales.aggregate({
				where: { ...completed, ...side },
				_sum: { realCount: true },
				_count: true,
			}),
		),
	);

	const line = ({ _sum, _count }: typeof sold) =>
		`**${formatAmount(toGrosze(_sum.realCount ?? 0))} wPLN** (transakcje: ${_count})`;

	await interaction.reply({
		components: [
			new ContainerBuilder().addTextDisplayComponents(
				new TextDisplayBuilder().setContent(
					`## Twoje podsumowanie\n📤 Sprzedano: ${line(sold)}\n📥 Kupiono: ${line(bought)}\n\n-# Uwzględnia zakończone transakcje od 11.07.2026.`,
				),
			),
		],
		flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
	});
}
