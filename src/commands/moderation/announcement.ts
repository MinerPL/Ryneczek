import {
	AttachmentBuilder,
	BaseGuildTextChannel,
	ChannelType,
	ChatInputCommandInteraction,
	ColorResolvable,
	EmbedBuilder,
	MessageFlags,
	PermissionFlagsBits,
	SlashCommandBuilder,
} from "discord.js";
import Ryneczek from "#client";

/** Discord allows 10 embeds and 10 files in one message. */
const MAX_IMAGES = 10;
const IMAGE_OPTIONS = Array.from({ length: MAX_IMAGES }, (_, index) =>
	index === 0 ? "zdjęcie" : `zdjęcie${index + 1}`,
);
const IMAGE_TYPES: Record<string, string> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/gif": "gif",
	"image/webp": "webp",
};

const command = new SlashCommandBuilder()
	.setName("announcement")
	.setDescription("Wysyła ogłoszenie na wybrany kanał.")
	.setContexts(0)
	.setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
	.addChannelOption((option) =>
		option
			.setName("kanał")
			.setDescription("Kanał, na który ma zostać wysłane ogłoszenie.")
			.addChannelTypes(ChannelType.GuildAnnouncement, ChannelType.GuildText)
			.setRequired(true),
	)
	.addStringOption((option) =>
		option
			.setName("tytuł")
			.setDescription("Tytuł ogłoszenia.")
			.setRequired(true),
	)
	.addStringOption((option) =>
		option
			.setName("treść")
			.setDescription("Treść ogłoszenia.")
			.setRequired(true),
	)
	.addStringOption((option) =>
		option
			.setName("kolor")
			.setDescription("Kolor ogłoszenia.")
			.setRequired(false),
	);

for (const name of IMAGE_OPTIONS) {
	command.addAttachmentOption((option) =>
		option
			.setName(name)
			.setDescription("Zdjęcie do ogłoszenia (PNG, JPG, GIF lub WEBP).")
			.setRequired(false),
	);
}

export const data = { ...command.toJSON() };

export async function run(
	_client: Ryneczek,
	interaction: ChatInputCommandInteraction,
) {
	const channel = interaction.options.getChannel(
		"kanał",
	) as BaseGuildTextChannel;
	const title = interaction.options.getString("tytuł");
	const content = interaction.options.getString("treść");
	const color = (interaction.options.getString("kolor") ||
		"#87b55b") as ColorResolvable;

	const images = IMAGE_OPTIONS.map((name) =>
		interaction.options.getAttachment(name),
	).filter((image) => image !== null);
	const typeOf = (image: (typeof images)[number]) =>
		IMAGE_TYPES[image.contentType?.split(";")[0] ?? ""];
	if (images.some((image) => !typeOf(image))) {
		return interaction.reply({
			content: "Możesz dodać tylko zdjęcia PNG, JPG, GIF lub WEBP!",
			flags: MessageFlags.Ephemeral,
		});
	}

	const embed = new EmbedBuilder()
		.setTitle(title)
		.setDescription(content)
		.setColor(color)
		.setFooter({
			text: interaction.guild.name,
			iconURL: interaction.guild.iconURL(),
		})
		.setTimestamp();

	// Uploaded again, because links to command attachments expire.
	const files = images.map(
		(image, index) =>
			new AttachmentBuilder(image.url, {
				name: `zdjecie-${index + 1}.${typeOf(image)}`,
			}),
	);
	const embeds = [embed];
	for (const [index, file] of files.entries()) {
		const target = index === 0 ? embed : new EmbedBuilder().setColor(color);
		target.setImage(`attachment://${file.name}`);
		if (index > 0) {
			embeds.push(target);
		}
	}

	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	try {
		await channel.send({ embeds, files });
	} catch (error) {
		console.error("Announcement error:", error);
		return interaction.editReply(
			"Nie udało się wysłać ogłoszenia. Sprawdź uprawnienia bota na tym kanale i rozmiar zdjęć.",
		);
	}
	await interaction.editReply("Wysłano ogłoszenie.");
}
