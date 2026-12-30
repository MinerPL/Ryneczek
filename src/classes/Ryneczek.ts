import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import {
	AnySelectMenuInteraction,
	APIModalInteractionResponseCallbackData,
	BaseGuildTextChannel,
	ButtonInteraction,
	Client,
	Collection,
	CommandInteraction,
	ForumChannel,
	Guild,
	IntentsBitField,
	ModalSubmitInteraction,
	Partials,
} from "discord.js";
import { ChannelType } from "discord-api-types/v10";
import { CommandHandler } from "#handlers/CommandHandler";
import EventHandler from "#handlers/EventHandler";
import { InteractionHandler } from "#handlers/InteractionHandler";
import { Prisma, PrismaClient } from "#prisma";
import { InteractionType } from "#types/Commands";
import { Config } from "#types/Config";
import config from "../../config.json" with { type: "json" };

import HostingsCreateManyInput = Prisma.HostingsCreateManyInput;

import * as Sentry from "@sentry/node";
import PsHostApi from "#agents/pshostApi";
import SkillHostApi from "#agents/skillhostApi";
import ImapHandler from "#handlers/ImapHandler";
import MiddlemanService from "#utils/middleman/service";

const durations = {
	ms: 1,
	s: 1000,
	m: 60 * 1000,
	h: 60 * 60 * 1000,
	d: 24 * 60 * 60 * 1000,
	w: 7 * 24 * 60 * 60 * 1000,
	mo: 30 * 24 * 60 * 60 * 1000,
	y: 365.25 * 24 * 60 * 60 * 1000,
};

export default class Ryneczek extends Client {
	// biome-ignore lint/suspicious/noExplicitAny: to much things to change to add type here
	commands: Collection<string, any>;
	interactions: Collection<string, InteractionType>;
	config: Config;
	prisma: PrismaClient;
	middleman: MiddlemanService;
	Sentry: Sentry.NodeClient;

	constructor() {
		super({
			intents: [
				IntentsBitField.Flags.Guilds,
				IntentsBitField.Flags.GuildMessages,
				IntentsBitField.Flags.GuildMembers,
				IntentsBitField.Flags.GuildModeration,
				IntentsBitField.Flags.MessageContent,
				IntentsBitField.Flags.DirectMessages,
			],
			// Without it, leaves of uncached members are not emitted
			partials: [Partials.GuildMember],
			allowedMentions: {
				repliedUser: false,
				users: [],
				parse: [],
				roles: [],
			},
		});

		this.commands = new Collection();
		this.interactions = new Collection();

		this.config = config;
	}

	async init(): Promise<void> {
		if (process.env.SENTRY_URL !== "") {
			this.Sentry = Sentry.init({
				dsn: process.env.SENTRY_URL,
				normalizeDepth: 10,
				// Sentry 11 collects all of this by default, and it could include
				// API keys, payment details or users' accounts.
				dataCollection: {
					userInfo: false,
					cookies: false,
					httpHeaders: { request: false, response: false },
					httpBodies: [],
					urlQueryParams: false,
					databaseQueryData: false,
					queues: false,
					stackFrameVariables: false,
				},
			});
		}

		this.prisma = new PrismaClient({
			adapter: new PrismaBetterSqlite3({ url: process.env.DATABASE_URL }),
		});

		const { pshost, skillhost } = this.config.api_keys ?? {};
		const { pshost_unique_amounts, skillhost_unique_amounts } =
			this.config.middleman ?? {};
		this.middleman = new MiddlemanService(
			this.prisma,
			{
				...(pshost ? { pshost: new PsHostApi(pshost) } : {}),
				...(skillhost ? { skillhost: new SkillHostApi(skillhost) } : {}),
			},
			[
				...((pshost_unique_amounts ?? true) ? ["pshost"] : []),
				...(skillhost_unique_amounts ? ["skillhost"] : []),
			],
		);

		await this.initHostings();
		this.login(this.config.token).then(() => null);

		this.commands = await new CommandHandler(this).loadCommands();
		this.interactions = await new InteractionHandler(this).loadInteractions();

		new EventHandler(this).loadEvents().then(() => null);
		if (this.config.imap.enabled) {
			setTimeout(() => new ImapHandler(this).start().then(() => null), 1000)
		}

		process.on("unhandledRejection", (reason) => {
			if (this.Sentry) {
				this.Sentry.captureException(reason);
			}

			console.error("Unhandled Rejection reason:", reason);
		});
		process.on("uncaughtException", (error) => {
			if (this.Sentry) {
				this.Sentry.captureException(error);
			}

			console.error("Uncaught Exception:", error);
		});
	}

	ms(time?: string): number {
		if (!time) {
			return undefined;
		}

		if (typeof time !== "string") {
			throw new Error("Time is not a string!");
		}

		const chunks = this.chunk(
			time.split(/(\d+)(mo|[smhdyw])/gim).filter((e) => e),
			2,
		);

		let ms = 0;

		for (const array of chunks) {
			ms += durations[array[1] || "s"] * Number(array[0]);
		}

		if (isNaN(ms)) {
			return undefined;
		}

		return ms;
	}

	chunk(array: any[], size: number): string[][] {
		const arr = [];
		for (let i = 0; i < array.length; i += size) {
			arr.push(array.slice(i, i + size));
		}
		return arr;
	}

	async useModal(
		interaction:
			| CommandInteraction
			| ButtonInteraction
			| AnySelectMenuInteraction,
		modal: APIModalInteractionResponseCallbackData,
		timeout = this.ms("60s"),
	): Promise<null | ModalSubmitInteraction> {
		await interaction.showModal(modal);

		return interaction
			.awaitModalSubmit({
				time: timeout,
				filter: (filterInteraction) =>
					filterInteraction.customId === modal.custom_id &&
					filterInteraction.user.id === interaction.user.id,
			})
			.catch(() => null);
	}

	async fetchMessages(
		guild: Guild,
		limit = 100,
		before = null,
		after = null,
		around = null,
	) {
		let count = 0;

		for (const channel of guild.channels.cache
			.filter(
				(x) =>
					![
						ChannelType.GuildCategory,
						ChannelType.GuildDirectory,
						ChannelType.GuildStageVoice,
					].includes(x.type),
			)
			.values()) {
			if (channel instanceof ForumChannel) {
				for (const thread of channel.threads.cache.values()) {
					const fetched = await thread.messages
						.fetch({
							limit,
							before,
							after,
							around,
						})
						.catch(() => null);
					count += fetched?.size || 0;
				}
			} else {
				const fetched = await (channel as BaseGuildTextChannel).messages
					.fetch({
						limit,
						before,
						after,
						around,
					})
					.catch(() => null);
				count += fetched?.size || 0;
			}
		}

		return count;
	}

	async initHostings() {
		// Other is a default hosting for this table
		const hostings: HostingsCreateManyInput[] = [
			{
				hosting_id: "other",
				name: "Inne",
				website: null,
				icon: null,
				emoji: "❓",
			},
		];

		if ((await this.prisma.hostings.count()) === 0) {
			await this.prisma.hostings.createMany({
				data: hostings,
			});
		}
	}
}
