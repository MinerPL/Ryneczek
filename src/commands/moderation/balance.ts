import {
	ChatInputCommandInteraction,
	GuildMember,
	MessageFlags,
	PermissionFlagsBits,
	SlashCommandBuilder,
} from "discord.js";
import Ryneczek from "#client";
import { HOSTING_CHOICES, HOSTINGS, Provider } from "#utils/middleman/hostings";
import { formatAmount } from "#utils/middleman/logic";
import { code } from "#utils/middleman/panel";
import { DealError } from "#utils/middleman/service";

const SHOWN_ENTRIES = 5;

const UNAVAILABLE: Partial<Record<Provider, string>> = {
	icehost: "IceHost blokuje zapytania botów (zabezpieczenie Cloudflare).",
	ivhost:
		"IVHost nie ma klucza API do stanu konta, potrzebne byłoby logowanie hasłem.",
	pukawka: "Nie znaleziono w API Pukawki możliwości sprawdzenia stanu konta.",
};

export const data = {
	...new SlashCommandBuilder()
		.setName("balance")
		.setDescription("Pokazuje stan konta middleman i ostatnie przelewy")
		.setContexts(0)
		.addStringOption((option) =>
			option
				.setName("hosting")
				.setDescription("Hosting, którego stan konta chcesz sprawdzić")
				.setRequired(true)
				.addChoices(...HOSTING_CHOICES),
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

	const provider = interaction.options.getString("hosting", true) as Provider;
	const { name } = HOSTINGS[provider];
	if (UNAVAILABLE[provider]) {
		return interaction.editReply(
			`${UNAVAILABLE[provider]} Sprawdź stan konta w panelu hostingu.`,
		);
	}
	if (!client.middleman.canAutomate(provider)) {
		return interaction.editReply(
			`Brak klucza API ${name} w konfiguracji bota.`,
		);
	}

	try {
		const { balance, entries } = await client.middleman.wallet(provider);
		const held = await client.middleman.heldFunds(provider);
		const recent = [...entries]
			.sort((a, b) => b.timestamp - a.timestamp)
			.slice(0, SHOWN_ENTRIES)
			.map(
				({ timestamp, action, amount }) =>
					`${amount < 0 ? "📤" : "📥"} **${amount > 0 ? "+" : ""}${formatAmount(amount)} wPLN** ${code(action.slice(0, 100))} <t:${Math.floor(timestamp / 1000)}:R>`,
			);
		await interaction.editReply(
			`## ${name}\n**Stan konta:** ${formatAmount(balance)} wPLN\n**Zarezerwowane:** ${formatAmount(held)} wPLN\n\n**Ostatnie przelewy:**\n${recent.join("\n") || "Brak"}`,
		);
	} catch (error) {
		if (!(error instanceof DealError)) {
			throw error;
		}
		await interaction.editReply(error.message);
	}
}
