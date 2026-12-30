import {
	AttachmentBuilder,
	BaseGuildTextChannel,
	ChannelType,
	ChatInputCommandInteraction,
	ColorResolvable,
	ContainerBuilder,
	FileUploadBuilder,
	LabelBuilder,
	MediaGalleryBuilder,
	MediaGalleryItemBuilder,
	MessageFlags,
	ModalBuilder,
	PermissionFlagsBits,
	resolveColor,
	SlashCommandBuilder,
	TextDisplayBuilder,
} from "discord.js";
import Ryneczek from "#client";

/** Discord allows 10 files in one message and 10 items in one gallery. */
const MAX_IMAGES = 10;
const IMAGE_TYPES: Record<string, string> = {
	"image/png": "png",
	"image/jpeg": "jpg",
	"image/gif": "gif",
	"image/webp": "webp",
};

export const data = {
	...new SlashCommandBuilder()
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
				.setMaxLength(256)
				.setRequired(true),
		)
		.addStringOption((option) =>
			option
				.setName("treść")
				.setDescription("Treść ogłoszenia.")
				.setMaxLength(3500)
				.setRequired(true),
		)
		.addStringOption((option) =>
			option
				.setName("kolor")
				.setDescription("Kolor ogłoszenia.")
				.setRequired(false),
		)
		.addBooleanOption((option) =>
			option
				.setName("zdjęcia")
				.setDescription("Otwiera okno, w którym dodasz do 10 zdjęć naraz.")
				.setRequired(false),
		)
		.toJSON(),
};

export async function run(
	client: Ryneczek,
	interaction: ChatInputCommandInteraction,
) {
	const channel = interaction.options.getChannel(
		"kanał",
	) as BaseGuildTextChannel;
	const title = interaction.options.getString("tytuł");
	const content = interaction.options.getString("treść");
	let color: number;
	try {
		color = resolveColor(
			(interaction.options.getString("kolor") || "#87b55b") as ColorResolvable,
		);
	} catch {
		return interaction.reply({
			content: "Nieprawidłowy kolor! Użyj formatu `#87b55b`.",
			flags: MessageFlags.Ephemeral,
		});
	}

	const modal = interaction.options.getBoolean("zdjęcia")
		? await client.useModal(
				interaction,
				new ModalBuilder()
					.setCustomId(`announcement_images_${interaction.id}`)
					.setTitle("Zdjęcia do ogłoszenia")
					.addLabelComponents(
						new LabelBuilder()
							.setLabel("Zdjęcia (PNG, JPG, GIF lub WEBP)")
							.setFileUploadComponent(
								new FileUploadBuilder()
									.setCustomId("images")
									.setMaxValues(MAX_IMAGES)
									.setRequired(true),
							),
					)
					.toJSON(),
				client.ms("10m"),
			)
		: interaction;
	// The window was closed, so nothing should be posted.
	if (!modal) {
		return;
	}
	await modal.deferReply({ flags: MessageFlags.Ephemeral });

	const images = modal.isModalSubmit()
		? [...modal.fields.getUploadedFiles("images", true).values()]
		: [];
	const typeOf = (image: (typeof images)[number]) =>
		IMAGE_TYPES[image.contentType?.split(";")[0] ?? ""];
	if (images.some((image) => !typeOf(image))) {
		return modal.editReply(
			"Możesz dodać tylko zdjęcia PNG, JPG, GIF lub WEBP!",
		);
	}

	// Uploaded again, because links to uploaded files expire.
	const files = images.map(
		(image, index) =>
			new AttachmentBuilder(image.url, {
				name: `zdjecie-${index + 1}.${typeOf(image)}`,
			}),
	);
	const container = new ContainerBuilder()
		.setAccentColor(color)
		.addTextDisplayComponents(
			new TextDisplayBuilder().setContent(`## ${title}\n${content}`),
		);
	if (files.length) {
		container.addMediaGalleryComponents(
			new MediaGalleryBuilder().addItems(
				files.map((file) =>
					new MediaGalleryItemBuilder().setURL(`attachment://${file.name}`),
				),
			),
		);
	}
	container.addTextDisplayComponents(
		new TextDisplayBuilder().setContent(
			`-# ${interaction.guild.name} • <t:${Math.floor(Date.now() / 1000)}:f>`,
		),
	);

	try {
		await channel.send({
			components: [container],
			files,
			flags: MessageFlags.IsComponentsV2,
			// Unlike in embeds, mentions in this layout would ping people.
			allowedMentions: { parse: [] },
		});
	} catch (error) {
		console.error("Announcement error:", error);
		return modal.editReply(
			"Nie udało się wysłać ogłoszenia. Sprawdź uprawnienia bota na tym kanale i rozmiar zdjęć.",
		);
	}
	await modal.editReply("Wysłano ogłoszenie.");
}
