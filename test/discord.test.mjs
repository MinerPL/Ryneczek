import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	ContainerBuilder,
} from "discord.js";
import { authorization } from "#agents/skillhostApi";
import { PrismaClient } from "#prisma";
import { sendPanel } from "#utils/middleman/panel";
import MiddlemanService from "#utils/middleman/service";
import * as balance from "../dist/commands/moderation/balance.js";
import * as transfer from "../dist/commands/moderation/transfer.js";
import * as stats from "../dist/commands/user/stats.js";
import { run as mail } from "../dist/events/agents/mail.js";
import { run as click } from "../dist/interactions/mm.js";
import { run as request } from "../dist/interactions/request.js";
import { run as confirm } from "../dist/interactions/transfer.js";
import { closeUserDeals } from "../dist/utils/closeUserDeals.js";

const dir = mkdtempSync(join(tmpdir(), "middleman-ui-"));
const file = join(dir, "test.db");
const db = new DatabaseSync(file);
for (const name of readdirSync("prisma/migrations").sort()) {
	if (/^\d/.test(name)) {
		db.exec(readFileSync(`prisma/migrations/${name}/migration.sql`, "utf8"));
	}
}
db.close();
const prisma = new PrismaClient({
	adapter: new PrismaBetterSqlite3({ url: `file:${file}` }),
});
after(async () => {
	await prisma.$disconnect();
	rmSync(dir, { recursive: true, force: true });
});

const BUYER = "111111111111111111";
const SELLER = "222222222222222222";
const STAFF = "333333333333333333";
const OTHER = "444444444444444444";
const ROLE = "555555555555555555";

const wallet = {
	balance: 0,
	entries: [{ timestamp: 1, action: "start", amount: 0 }],
	transfers: [],
	async snapshot() {
		return { balance: this.balance, entries: [...this.entries] };
	},
	async transfer(email, amount) {
		this.transfers.push({ email, amount });
		return { status: "sent" };
	},
	add(amount, action) {
		this.balance += amount;
		this.entries.push({
			timestamp: this.entries.length + 1,
			action,
			amount,
		});
	},
};

// Serialising runs the validation built into discord.js.
const render = (message) => {
	const text = JSON.stringify(
		(message.components ?? []).map((c) => c.toJSON()),
	);
	return `${message.content ?? ""}${text}`;
};
const sent = [];
const BOT = "666666666666666666";
/** Messages on the deal's channel, with their current buttons. */
const posted = new Map();
const post = (components) => {
	const message = {
		id: String(1000 + posted.size),
		author: { id: BOT },
		components,
		edit: async (m) => {
			message.components = m.components.map((c) => ({ toJSON: () => c }));
		},
	};
	posted.set(message.id, message);
	return message;
};
/** Maps button IDs on a message to whether they are disabled. */
const buttonsOf = (message) =>
	Object.fromEntries(
		message.components
			.map((c) => c.toJSON())
			.flatMap((c) => c.components ?? [])
			.flatMap((row) => row.components ?? [])
			.map((b) => [
				b.custom_id.replace(/^mm_|_\d+$/g, ""),
				Boolean(b.disabled),
			]),
	);
const requestMessage = () =>
	post([
		new ContainerBuilder().addActionRowComponents(
			new ActionRowBuilder().addComponents(
				new ButtonBuilder()
					.setCustomId("close_ticket")
					.setLabel("Zamknij kanał")
					.setStyle(ButtonStyle.Secondary),
				new ButtonBuilder()
					.setCustomId("request_middleman")
					.setLabel("Poproś o middlemana")
					.setStyle(ButtonStyle.Secondary),
			),
		),
	]);
const channel = {
	id: "1",
	messages: { fetch: async () => posted },
	send: async (m) => {
		sent.push(render(m));
		return post(m.components ?? []);
	},
};
const notified = [];
const notify = {
	guild: { iconURL: () => "https://example.com/i.png" },
	send: async (m) => notified.push(render(m)),
};
let modalValues = {};
const client = {
	user: { id: BOT },
	prisma,
	middleman: new MiddlemanService(prisma, { pshost: wallet }, ["pshost"]),
	config: {
		admin_role: ROLE,
		notify_channel: "notify",
		api_keys: { pshost: "x" },
	},
	channels: { fetch: async () => channel, cache: { get: () => notify } },
	ms: () => 1000,
	useModal: async () => ({
		deferred: false,
		async deferReply() {
			this.deferred = true;
		},
		editReply: async ({ content }) => replies.push(content),
		fields: {
			getTextInputValue: (id) => modalValues[id],
			getStringSelectValues: (id) => [modalValues[id]],
		},
	}),
};
const replies = [];
const interaction = (user, extra = {}) => ({
	id: "1",
	user: { id: user },
	channelId: "chan",
	channel,
	member: { roles: { cache: { has: (r) => user === STAFF && r === ROLE } } },
	async deferReply() {
		this.deferred = true;
	},
	reply: async (m) => replies.push(render(m)),
	editReply: async (m) => replies.push(typeof m === "string" ? m : m.content),
	...extra,
});
const press = async (user, action, values = {}) => {
	modalValues = values;
	const { id } = await prisma.middlemanDeals.findFirst();
	await click(client, interaction(user, { customId: `mm_${action}_${id}` }));
	return replies.at(-1);
};
const state = async () => (await prisma.middlemanDeals.findFirst()).state;

test("the whole deal works through the Discord handlers", async () => {
	const sale = await prisma.sales.create({
		data: {
			buyerId: BUYER,
			amount: 50,
			channelId: "chan",
			isDone: false,
			offert: {
				create: {
					messageId: "m",
					channelId: "o",
					userId: SELLER,
					exchange: 2,
					count: 100,
					paymentMethod: "PayPal, BLIK",
					verifiedCount: false,
					sold: false,
					hosting: { create: { hosting_id: "pshost", name: "psHost" } },
				},
			},
		},
	});
	await request(client, interaction(OTHER, { customId: "request_auto" }));
	assert.equal(await prisma.middlemanDeals.count(), 0);
	await request(client, interaction(BUYER, { customId: "request_middleman" }));
	assert.match(replies.at(-1), /0\.01 do 0\.15 wPLN/);
	assert.equal(await prisma.middlemanDeals.count(), 0);
	await request(client, interaction(BUYER, { customId: "request_auto" }));
	assert.equal(await state(), "TERMS");

	const buyer = { method: "BLIK", account: "b@example.com", payer: "Jan" };
	assert.match(await press(SELLER, "terms", buyer), /nie jest dla Ciebie/);
	assert.match(
		await press(BUYER, "terms", { ...buyer, method: "PayPal" }),
		/metoda płatności/,
	);
	assert.match(
		await press(BUYER, "terms", { ...buyer, account: "2137" }),
		/adres email/,
	);
	await press(BUYER, "terms", buyer);
	await press(SELLER, "accept", {
		details: "SECRET",
		account: "s@example.com",
	});
	assert.equal(await state(), "DEPOSIT");
	assert.match(sent.at(-1), /50\.01 wPLN/);
	assert.match(sent[0], /Opłata:\*\* 0\.01 wPLN/);

	assert.match(await press(SELLER, "sent", { amount: "50" }), /nie zgadza/);
	assert.match(
		await press(SELLER, "sent", { amount: "50,01" }),
		/Nie widzimy jeszcze/,
	);
	assert.match(await press(BUYER, "cancelyes"), /mógł już wysłać/);
	wallet.add(5001, "Przelew środków od Ola");
	await press(SELLER, "sent", { amount: "50,01" });
	assert.equal(await state(), "FUNDED");

	assert.match(await press(BUYER, "paid"), /Najpierw/);
	assert.match(await press(SELLER, "refundyes"), /nie jest dla Ciebie/);
	assert.match(await press(BUYER, "pay"), /SECRET/);
	assert.ok(!sent.join().includes("SECRET"));
	await press(BUYER, "paid");
	assert.match(await press(BUYER, "receivedyes"), /nie jest dla Ciebie/);
	assert.match(await press(SELLER, "received"), /receivedyes/);
	assert.equal(await state(), "PAID");
	await press(SELLER, "receivedyes");
	assert.equal(await state(), "PAYOUT_SENT");
	assert.deepEqual(wallet.transfers, [
		{ email: "b@example.com", amount: 5000 },
	]);

	const email = (account) => ({
		from: { text: '"psHost.pl" <noreply@pshost.pl>' },
		subject: "Wymagana akcja: Potwierdź przelew środków - psHost.pl",
		text: `kwoty 50 wPLN do użytkownika Jan\n(${account}) [https://panel.pshost.pl/wallet/transferConfirm?token=abc]`,
	});
	await mail(client, email("evil@example.com"));
	assert.ok(!notified.join().includes("transferConfirm"));
	await mail(client, email("b@example.com"));
	assert.ok(notified.join().includes("transferConfirm"));

	await prisma.sales.update({ where: { id: sale.id }, data: { isDone: true } });
});

test("/transfer refuses other users, amounts, hostings and repeats", async () => {
	const deal = await prisma.middlemanDeals.findFirst();
	const run = async (user, hosting, amount, retry = null) => {
		await transfer.run(
			client,
			interaction(user, {
				options: {
					getString: (name) => (name === "hosting" ? hosting : null),
					getNumber: () => amount,
					getBoolean: () => retry,
				},
			}),
		);
		return replies.at(-1);
	};
	assert.match(await run(OTHER, "pshost", 50.01), /uprawnień/);
	assert.match(await run(STAFF, "icehost", 50.01), /innego hostingu/);
	assert.match(await run(STAFF, "pshost", 50), /już zlecony/);
	assert.equal(wallet.transfers.length, 1);
	await prisma.middlemanDeals.update({
		where: { id: deal.id },
		data: { state: "PAYOUT_READY" },
	});
	assert.match(await run(STAFF, "pshost", 50.01), /dokładnie 50 wPLN/);
	assert.match(await run(STAFF, "pshost", 50), /Przelew zlecony/);
	assert.equal(wallet.transfers.length, 2);
});

test("staff can settle a dispute, but not in their own deal", async () => {
	const deal = await prisma.middlemanDeals.findFirst();
	const set = (data) =>
		prisma.middlemanDeals.update({ where: { id: deal.id }, data });
	await set({ state: "DISPUTED", sellerId: STAFF });
	assert.match(await press(STAFF, "ruleselleryes"), /własnej transakcji/);
	await set({ sellerId: SELLER });
	assert.match(await press(STAFF, "info"), /SECRET/);
	await press(STAFF, "ruleselleryes");
	assert.equal(wallet.transfers.at(-1).email, "s@example.com");
});

test("every panel is a valid Discord message", async () => {
	const deal = await prisma.middlemanDeals.findFirst();
	for (const automatic of [true, false]) {
		for (const state of [
			"TERMS",
			"SELLER_APPROVAL",
			"DEPOSIT",
			"DEPOSIT_REVIEW",
			"FUNDED",
			"PAID",
			"DISPUTED",
			"PAYOUT_READY",
			"PAYOUT_SENT",
			"COMPLETED",
			"REFUNDED",
			"CANCELLED",
		]) {
			await sendPanel(client, { ...deal, automatic, state });
		}
	}
});

test("/balance is for staff only and shows the newest transfers first", async () => {
	const run = async (user, hosting) => {
		await balance.run(
			client,
			interaction(user, { options: { getString: () => hosting } }),
		);
		return replies.at(-1);
	};
	assert.match(await run(OTHER, "pshost"), /uprawnień/);
	for (const hosting of ["icehost", "ivhost", "pukawka"]) {
		assert.match(await run(STAFF, hosting), /panelu hostingu/);
	}
	assert.match(await run(STAFF, "skillhost"), /Brak klucza API SkillHost/);
	wallet.add(1007, "Przelew środków od Ola");
	wallet.add(-200, "Przelew środków do Jan");
	const shown = await run(STAFF, "pshost");
	assert.ok(shown.includes(`${(wallet.balance / 100).toFixed(2)} wPLN`));
	assert.ok(shown.indexOf("-2 wPLN") < shown.indexOf("+10.07 wPLN"));
	assert.ok(shown.indexOf("-2 wPLN") > 0);

	const { snapshot } = wallet;
	wallet.snapshot = async () => {
		throw new Error("offline");
	};
	assert.match(await run(STAFF, "pshost"), /Nie udało się odczytać/);
	wallet.snapshot = snapshot;
});

test("/transfer with a recipient asks first, then sends", async () => {
	const deal = await prisma.middlemanDeals.findFirst();
	const run = async (user, channelId, recipient, amount) => {
		await transfer.run(
			client,
			interaction(user, {
				channelId,
				options: {
					getString: (name) => (name === "hosting" ? "pshost" : recipient),
					getNumber: () => amount,
					getBoolean: () => null,
				},
			}),
		);
		return replies.at(-1);
	};
	const last = () =>
		prisma.middlemanTransfers.findFirst({ orderBy: { id: "desc" } });
	const accept = async (user) => {
		const { id } = await last();
		await confirm(client, interaction(user, { customId: `transfer_${id}` }));
		return replies.at(-1);
	};
	wallet.add(100_000, "Przelew środków od Ola");
	const before = wallet.transfers.length;

	assert.match(await run(OTHER, "x", "a@example.com", 20), /uprawnień/);
	assert.match(await run(STAFF, "x", null, 20), /Podaj odbiorcę/);
	assert.match(await run(STAFF, "x", "a@example.com", 20), /Potwierdź/);
	assert.equal(wallet.transfers.length, before);
	assert.match(await accept(OTHER), /uprawnień/);
	assert.match(await accept(STAFF), /Przelew zlecony/);
	assert.deepEqual(wallet.transfers.at(-1), {
		email: "a@example.com",
		amount: 2000,
	});
	assert.match(notified.at(-1), /20 wPLN.*a@example\.com/);
	await mail(client, {
		from: { text: '"psHost.pl" <noreply@pshost.pl>' },
		subject: "Wymagana akcja: Potwierdź przelew środków - psHost.pl",
		text: "kwoty 20 wPLN do użytkownika Ala\n(a@example.com) [https://panel.pshost.pl/wallet/transferConfirm?token=staff]",
	});
	assert.match(notified.at(-1), /token=staff/);

	// In a ticket: only when its payout is due, and the change is public.
	const set = (state) =>
		prisma.middlemanDeals.update({
			where: { id: deal.id },
			data: { state, payoutTarget: "buyer" },
		});
	await set("PAID");
	assert.match(await run(STAFF, "chan", "b2@example.com", 50), /nie czeka/);
	await set("PAYOUT_READY");
	assert.match(await run(STAFF, "chan", "b2@example.com", 50), /zmieni konto/);
	await accept(STAFF);
	assert.equal(wallet.transfers.at(-1).email, "b2@example.com");
	assert.ok(sent.some((m) => /zmienił.*b2@example\.com/.test(m)));
	assert.equal(await state(), "PAYOUT_SENT");
});

test("the SkillHost key works with or without the user ID", () => {
	assert.equal(authorization("12556 abc"), "12556 abc");
	assert.equal(authorization(" abc\n"), "12556 abc");
});

test("SkillHost links are posted only for transfers ordered through the bot", async () => {
	const { middleman } = client;
	const skill = { ...wallet, balance: 100_000, transfers: [] };
	client.middleman = new MiddlemanService(prisma, { skillhost: skill }, []);
	try {
		const letter = {
			from: { text: '"SkillHost.PL" <noreply@skillhost.pl>' },
			subject: "Potwierdź transfer środków na inne konto | SkillHost.PL",
			text: "Kwota: 25,50 wPLN\nOdbiorca (ID): 333\n\nZakończ transfer: https://panel.skillhost.pl/panel/konto/potwierdz_transfer/x/\n",
		};
		notified.length = 0;
		await mail(client, letter);
		assert.ok(!notified.join().includes("potwierdz_transfer"));
		assert.match(notified.join(), /SkillHost/);

		const draft = await client.middleman.draftTransfer(
			STAFF,
			"skillhost",
			"333",
			2550,
		);
		await confirm(
			client,
			interaction(STAFF, { customId: `transfer_${draft.id}` }),
		);
		assert.equal(skill.transfers.length, 1);
		notified.length = 0;
		await mail(client, letter);
		assert.ok(notified.join().includes("potwierdz_transfer"));
	} finally {
		client.middleman = middleman;
	}
});

test("a ban never closes a ticket while the middleman holds wPLN", async () => {
	const seller = "777777777777777777";
	const { channels, users } = client;
	const fetched = [];
	client.users = { cache: new Map(), fetch: async () => null };
	client.channels = {
		cache: { get: () => undefined },
		fetch: async (id) => {
			fetched.push(id);
			return channel;
		},
	};
	try {
		const make = async (state) =>
			prisma.sales.create({
				data: {
					buyerId: "888888888888888888",
					amount: 50,
					channelId: `ban-${state}`,
					isDone: false,
					offert: {
						create: {
							messageId: `ban-${state}`,
							channelId: "offer",
							userId: seller,
							exchange: 2,
							count: 50,
							paymentMethod: "BLIK",
							verifiedCount: false,
							sold: true,
							hosting: { create: { hosting_id: "pshost", name: "psHost" } },
						},
					},
					...(state === "NONE"
						? {}
						: {
								deals: {
									create: {
										channelId: `ban-${state}`,
										provider: "pshost",
										automatic: true,
										state,
										sellerId: seller,
										buyerId: "888888888888888888",
										amount: 5000,
										depositAmount: 5001,
										price: 2500,
									},
								},
							}),
				},
			});
		const expected = {
			NONE: [true, null],
			CANCELLED: [true, "CANCELLED"],
			TERMS: [true, "CANCELLED"],
			SELLER_APPROVAL: [true, "CANCELLED"],
			DEPOSIT: [false, "DEPOSIT"],
			DEPOSIT_REVIEW: [false, "DEPOSIT_REVIEW"],
			FUNDED: [false, "DISPUTED"],
			PAYING: [false, "DISPUTED"],
			PAID: [false, "DISPUTED"],
			DISPUTED: [false, "DISPUTED"],
			PAYOUT_READY: [false, "PAYOUT_READY"],
			PAYOUT_SENT: [false, "PAYOUT_SENT"],
			COMPLETED: [false, "COMPLETED"],
			REFUNDED: [false, "REFUNDED"],
		};
		const ids = {};
		for (const state of Object.keys(expected)) {
			ids[state] = (await make(state)).id;
		}
		sent.length = 0;
		await closeUserDeals(client, seller);
		for (const [state, [closed, after]] of Object.entries(expected)) {
			const sale = await prisma.sales.findUnique({
				where: { id: ids[state] },
				include: { deals: true },
			});
			assert.equal(sale.isClosed, closed, state);
			assert.equal(sale.deals[0]?.state ?? null, after, state);
		}
		assert.equal(sent.filter((m) => m.includes("zbanowany")).length, 8);
	} finally {
		client.channels = channels;
		client.users = users;
	}
});

test("/stats sums only the user's own completed sales", async () => {
	const user = "888888888888888888";
	const run = async () => {
		await stats.run(client, interaction(user));
		return replies.at(-1);
	};
	assert.match(await run(), /Sprzedano: \*\*0 wPLN\*\* \(transakcje: 0\)/);

	const { hostingId } = await prisma.offerts.findFirst();
	const add = async (seller, buyerId, realCount, isDone = true) => {
		const offert = await prisma.offerts.create({
			data: {
				messageId: "m",
				channelId: "o",
				userId: seller,
				hostingId,
				exchange: 2,
				count: 100,
				paymentMethod: "BLIK",
				verifiedCount: false,
				sold: true,
			},
		});
		await prisma.sales.create({
			data: {
				offertId: offert.id,
				buyerId,
				amount: 999,
				channelId: "stats",
				isDone,
				isClosed: true,
				realCount,
			},
		});
	};
	await add(user, OTHER, 0.1);
	await add(user, OTHER, 0.2);
	await add(user, OTHER, 0); // closed before final amounts were stored
	await add(user, OTHER, 70, false);
	await add(OTHER, user, 25);
	await add(OTHER, BUYER, 40);

	const shown = await run();
	assert.match(shown, /Sprzedano: \*\*0\.30 wPLN\*\* \(transakcje: 2\)/);
	assert.match(shown, /Kupiono: \*\*25 wPLN\*\* \(transakcje: 1\)/);
});

test("a hosting without an API only calls staff", async () => {
	const hosting = await prisma.hostings.create({
		data: { hosting_id: "icehost", name: "IceHost" },
	});
	const offert = await prisma.offerts.create({
		data: {
			messageId: "ice-m",
			channelId: "ice-o",
			userId: SELLER,
			hostingId: hosting.id,
			exchange: 2,
			count: 100,
			paymentMethod: "PayPal",
			verifiedCount: false,
			sold: false,
		},
	});
	const sale = await prisma.sales.create({
		data: {
			offertId: offert.id,
			buyerId: BUYER,
			amount: 60,
			channelId: "ice",
			isDone: false,
		},
	});
	const messages = [];
	const message = requestMessage();
	await request(client, {
		user: { id: BUYER },
		member: { roles: { cache: new Map() } },
		channelId: "ice",
		customId: "request_middleman",
		channel: { send: async (m) => messages.push(render(m)) },
		message,
		deferReply: async () => null,
		editReply: async () => null,
	});
	assert.equal(messages.length, 1);
	assert.match(messages[0], /Proces zakupu/);
	assert.match(messages[0], new RegExp(`<@&${ROLE}>`));
	assert.deepEqual(buttonsOf(message), {
		close_ticket: false,
		request_middleman: true,
	});
	assert.equal(
		await prisma.middlemanDeals.count({ where: { saleId: sale.id } }),
		0,
	);
	const updated = await prisma.sales.findUnique({ where: { id: sale.id } });
	assert.equal(updated.middleman, true);
});

test("only the newest step has working buttons", async () => {
	posted.clear();
	const main = requestMessage();
	const deal = {
		id: 7,
		channelId: "chan",
		provider: "pshost",
		automatic: true,
		buyerId: BUYER,
		sellerId: SELLER,
		amount: 5000,
		depositAmount: 5001,
		price: 2500,
	};
	const step = async (state) => {
		await sendPanel(client, { ...deal, state });
		return [...posted.values()].at(-1);
	};

	const terms = await step("TERMS");
	assert.deepEqual(buttonsOf(main), {
		close_ticket: false,
		request_middleman: true,
	});
	assert.deepEqual(buttonsOf(terms), { terms: false, cancel: false });

	const review = await step("DEPOSIT_REVIEW");
	assert.deepEqual(buttonsOf(terms), { terms: true, cancel: true });
	const funded = await step("FUNDED");
	assert.deepEqual(buttonsOf(review), {
		depositok: true,
		depositbad: true,
		info: false,
	});
	assert.ok(Object.values(buttonsOf(funded)).every((disabled) => !disabled));

	// After cancelling, the middleman can be requested again.
	await step("CANCELLED");
	assert.equal(buttonsOf(main).request_middleman, false);

	// A Discord error must not stop the deal.
	const { fetch } = channel.messages;
	channel.messages.fetch = async () => {
		throw new Error("Missing Access");
	};
	await step("PAID");
	channel.messages.fetch = fetch;
	assert.match(sent.at(-1), /potwierdzenie płatności/);
});
