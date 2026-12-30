import assert from "node:assert/strict";
import { test } from "node:test";
import { data, run } from "../dist/commands/moderation/announcement.js";

const announce = async (images, send) => {
	const sent = [];
	const replies = [];
	const reply = async (m) => replies.push(m.content ?? m);
	await run(null, {
		guild: { name: "Ryneczek", iconURL: () => "https://example.com/i.png" },
		options: {
			getChannel: () => ({ send: send ?? (async (m) => sent.push(m)) }),
			getString: (name) => (name === "kolor" ? null : name),
			getAttachment: (name) => images[name] ?? null,
		},
		deferReply: async () => null,
		reply,
		editReply: reply,
	});
	return { message: sent[0], reply: replies.at(-1) };
};
const image = (contentType) => ({
	url: "https://example.com/a",
	contentType,
});

test("announcements can have no, one or several images", async () => {
	assert.equal(data.options.filter((o) => o.type === 11).length, 10);

	const plain = await announce({});
	assert.equal(plain.message.embeds.length, 1);
	assert.equal(plain.message.files.length, 0);
	assert.equal(plain.message.embeds[0].toJSON().image, undefined);

	const { message, reply } = await announce({
		zdjęcie: image("image/png"),
		zdjęcie3: image("image/jpeg"),
	});
	assert.deepEqual(
		message.embeds.map((e) => e.toJSON().image.url),
		["attachment://zdjecie-1.png", "attachment://zdjecie-2.jpg"],
	);
	assert.deepEqual(
		message.files.map((f) => f.name),
		["zdjecie-1.png", "zdjecie-2.jpg"],
	);
	assert.equal(message.embeds[0].toJSON().title, "tytuł");
	assert.match(reply, /Wysłano/);

	const all = Object.fromEntries(
		data.options
			.filter((o) => o.type === 11)
			.map((o) => [o.name, image("image/png")]),
	);
	const full = await announce(all);
	assert.equal(full.message.embeds.length, 10);
	assert.equal(new Set(full.message.files.map((f) => f.name)).size, 10);
});

test("other files and failed sends are reported", async () => {
	const bad = await announce({ zdjęcie: image("application/pdf") });
	assert.equal(bad.message, undefined);
	assert.match(bad.reply, /tylko zdjęcia/);
	const failed = await announce({}, async () => {
		throw new Error("Missing Permissions");
	});
	assert.match(failed.reply, /Nie udało się/);
});
