import assert from "node:assert/strict";
import { test } from "node:test";
import { data, run } from "../dist/commands/moderation/announcement.js";

/** images: undefined = no window, null = window closed without sending. */
const announce = async (images, send, color = null) => {
	const sent = [];
	const replies = [];
	const modals = [];
	const target = (isModal) => ({
		deferReply: async () => null,
		editReply: async (m) => replies.push(m),
		isModalSubmit: () => isModal,
	});
	const client = {
		ms: () => 1000,
		useModal: async (_, modal) => {
			modals.push(modal);
			return (
				images && {
					...target(true),
					fields: {
						getUploadedFiles: () => new Map(images.map((x, i) => [i, x])),
					},
				}
			);
		},
	};
	await run(client, {
		...target(false),
		reply: async (m) => replies.push(m.content),
		id: "1",
		guild: { name: "Ryneczek", iconURL: () => "https://example.com/i.png" },
		options: {
			getChannel: () => ({ send: send ?? (async (m) => sent.push(m)) }),
			getString: (name) => (name === "kolor" ? color : name),
			getBoolean: () => images !== undefined,
		},
	});
	return { message: sent[0], reply: replies.at(-1), modal: modals[0] };
};
/** The parts of the only box in the message. */
const parts = (message) => {
	assert.equal(message.components.length, 1);
	return message.components[0].toJSON();
};
const gallery = (message) =>
	parts(message)
		.components.filter((x) => x.type === 12)
		.flatMap((x) => x.items.map((item) => item.media.url));
const image = (contentType) => ({
	url: "https://example.com/a",
	contentType,
});

test("announcements without images are sent straight away", async () => {
	assert.equal(data.options.filter((o) => o.type === 11).length, 0);
	const { message, modal, reply } = await announce();
	assert.equal(modal, undefined);
	assert.equal(message.files.length, 0);
	assert.deepEqual(gallery(message), []);
	assert.equal(parts(message).accent_color, 0x87b55b);
	assert.match(parts(message).components[0].content, /^## tytuł\ntreść$/);
	assert.deepEqual(message.allowedMentions, { parse: [] });
	assert.match(reply, /Wysłano/);
});

test("one window takes up to 10 images and shows them in one box", async () => {
	const { message, modal } = await announce([
		image("image/png"),
		image("image/jpeg"),
	]);
	assert.equal(modal.components[0].component.max_values, 10);
	assert.deepEqual(gallery(message), [
		"attachment://zdjecie-1.png",
		"attachment://zdjecie-2.jpg",
	]);
	assert.deepEqual(
		message.files.map((f) => f.name),
		["zdjecie-1.png", "zdjecie-2.jpg"],
	);

	const full = await announce(Array(10).fill(image("image/png")));
	assert.equal(new Set(gallery(full.message)).size, 10);
	assert.equal(full.message.files.length, 10);
});

test("nothing is posted for a closed window or other files", async () => {
	assert.equal((await announce(null)).message, undefined);
	const bad = await announce([image("application/pdf")]);
	assert.equal(bad.message, undefined);
	assert.match(bad.reply, /tylko zdjęcia/);
	const color = await announce(undefined, undefined, "zielony");
	assert.equal(color.message, undefined);
	assert.match(color.reply, /kolor/);
	const failed = await announce(undefined, async () => {
		throw new Error("Missing Permissions");
	});
	assert.match(failed.reply, /Nie udało się/);
});
