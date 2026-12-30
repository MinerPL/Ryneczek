import {
	ChatInputCommandInteraction,
	ContainerBuilder,
	MessageFlags,
	PermissionFlagsBits,
	SlashCommandBuilder,
	TextDisplayBuilder,
} from "discord.js";
import Ryneczek from "#client";
import {
	HOSTING_CHOICES,
	HOSTINGS,
	Provider,
} from "#utils/middleman/hostings";

export const data = {
	...new SlashCommandBuilder()
		.setName("accounts")
		.setDescription("Wysyła informacje o koncie Middleman")
		.setContexts(0)
		.addStringOption((option) =>
			option
				.setName("hosting")
				.setDescription("Hosting do którego chcesz wysłać informacje")
				.setRequired(true)
				.addChoices(...HOSTING_CHOICES),
		)
		.setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
		.toJSON(),
};

export async function run(
	_client: Ryneczek,
	interaction: ChatInputCommandInteraction,
) {
	const hosting = interaction.options.getString("hosting", true);

	const container = new ContainerBuilder().addTextDisplayComponents(
		new TextDisplayBuilder().setContent(
			`W celu skorzystania z usługi Middleman środki należy przelać na konto o ID/Mailu \`${HOSTINGS[hosting as Provider].account}\` w serwisie ${hosting}.`,
		),
	);

	await interaction.reply({
		components: [container],
		flags: MessageFlags.IsComponentsV2,
	});
}
