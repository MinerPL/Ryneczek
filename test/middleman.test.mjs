import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, beforeEach, test } from "node:test";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import SkillHost from "#agents/skillhost";
import { parseTransactions, transferResult } from "#agents/skillhostApi";
import { PrismaClient } from "#prisma";
import { findProvider } from "#utils/middleman/hostings";
import { parseAmount, pickUniqueAmount } from "#utils/middleman/logic";
import MiddlemanService from "#utils/middleman/service";

const dir = mkdtempSync(join(tmpdir(), "middleman-"));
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

class FakeWallet {
	time = 1000;
	balance = 10_000;
	entries = [{ timestamp: 1000, action: "start", amount: 10_000 }];
	transfers = [];
	result = { status: "sent" };
	add(amount, action = "Przelew środków od Jan") {
		this.balance += amount;
		const id = this.hasIds ? { id: `skillhost|${this.time}` } : {};
		this.entries.push({ ...id, timestamp: ++this.time, action, amount });
	}
	async snapshot() {
		return { balance: this.balance, entries: [...this.entries] };
	}
	async transfer(email, amount) {
		this.transfers.push({ email, amount });
		return this.result;
	}
}

let wallet;
let skill;
let service;
let counter = 0;

beforeEach(async () => {
	await prisma.middlemanTransfers.deleteMany();
	await prisma.middlemanClaims.deleteMany();
	await prisma.middlemanEvents.deleteMany();
	await prisma.middlemanDeals.deleteMany();
	wallet = new FakeWallet();
	skill = new FakeWallet();
	skill.hasIds = true;
	service = new MiddlemanService(prisma, { pshost: wallet, skillhost: skill }, [
		"pshost",
		"skillhost",
	]);
});

const newSale = async (amount = 50) => {
	const n = ++counter;
	const hosting = await prisma.hostings.create({
		data: { hosting_id: "pshost", name: "psHost" },
	});
	const offert = await prisma.offerts.create({
		data: {
			messageId: `m${n}`,
			channelId: `o${n}`,
			userId: `seller${n}`,
			hostingId: hosting.id,
			exchange: 2,
			count: 5000,
			paymentMethod: "BLIK",
			verifiedCount: false,
			sold: false,
		},
	});
	return prisma.sales.create({
		data: {
			offertId: offert.id,
			buyerId: `buyer${n}`,
			amount,
			channelId: `c${n}`,
			isDone: false,
		},
		include: { offert: true },
	});
};

const buyerTerms = {
	buyerAccount: "buyer@example.com",
	paymentMethod: "BLIK",
	payerName: "Jan",
};
const sellerTerms = {
	sellerAccount: "seller@example.com",
	paymentDetails: "123",
};

const toDeposit = async (amount, svc = service) => {
	const sale = await newSale(amount);
	let deal = await svc.create(sale, "pshost", sale.buyerId, true);
	deal = await svc.acceptAsBuyer(deal, buyerTerms);
	return svc.acceptAsSeller(deal, sellerTerms);
};
const toFunded = async (amount) => {
	const deal = await toDeposit(amount);
	wallet.add(deal.depositAmount);
	assert.equal((await service.checkDeposit(deal)).status, "funded");
	return service.get(deal.id);
};
const toReady = async (amount) =>
	service.queuePayout(await toFunded(amount), ["FUNDED"], "buyer", "x");
const state = async (deal) => (await service.get(deal.id)).state;

test("amounts are parsed strictly", () => {
	assert.equal(parseAmount("50,07"), 5007);
	assert.equal(parseAmount(" 50.5 "), 5050);
	for (const bad of ["", "-5", "1e3", "5.001", "abc", "Infinity"]) {
		assert.equal(parseAmount(bad), null);
	}
	assert.equal(pickUniqueAmount(5000, [5001, 5002]), 5003);
	assert.equal(
		pickUniqueAmount(
			0,
			Array.from({ length: 15 }, (_, i) => i + 1),
		),
		null,
	);
});

test("hostings are recognised by ID or name", () => {
	assert.equal(findProvider({ hosting_id: "x", name: "psHost.pl" }), "pshost");
	assert.equal(findProvider({ hosting_id: "other", name: "Inne" }), undefined);
});

test("full deal pays the locked buyer account once", async () => {
	const funded = await toFunded();
	const paid = await service.move(funded, ["FUNDED"], "PAID", "b");
	const ready = await service.queuePayout(paid, ["PAID"], "buyer", "s");
	assert.equal((await service.startPayout(ready.id, "bot")).status, "sent");
	assert.deepEqual(wallet.transfers, [
		{ email: "buyer@example.com", amount: 5000 },
	]);
	assert.deepEqual(await service.settlePayouts(), []);
	wallet.add(-ready.amount, "Przelew środków do Jan");
	assert.equal((await service.settlePayouts())[0].state, "COMPLETED");
});

test("each deal gets a different amount, also when created together", async () => {
	const sales = [await newSale(), await newSale(), await newSale()];
	const deals = await Promise.all(
		sales.map((s) => service.create(s, "pshost", "x", true)),
	);
	assert.equal(new Set(deals.map((d) => d.depositAmount)).size, 3);
});

test("one sale can't have two active deals", async () => {
	const sale = await newSale();
	const results = await Promise.allSettled([
		service.create(sale, "pshost", "a", true),
		service.create(sale, "pshost", "b", true),
	]);
	assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
});

test("missing, wrong, old and foreign deposits don't fund a deal", async () => {
	wallet.add(5001);
	const deal = await toDeposit();
	assert.equal((await service.checkDeposit(deal)).status, "missing");
	const other = await toDeposit();
	wallet.add(other.depositAmount);
	wallet.add(5000);
	assert.equal((await service.checkDeposit(deal)).status, "missing");
	assert.equal((await service.checkDeposit(other)).status, "funded");
});

test("a balance that differs from the history blocks the deal", async () => {
	const deal = await toDeposit();
	wallet.add(deal.depositAmount);
	wallet.balance -= 1;
	assert.equal((await service.checkDeposit(deal)).status, "mismatch");
	assert.equal(await state(deal), "DEPOSIT");
});

test("without unique amounts staff verify, and one transfer funds one deal", async () => {
	const svc = new MiddlemanService(prisma, { pshost: wallet }, []);
	const a = await toDeposit(50, svc);
	const b = await toDeposit(50, svc);
	wallet.add(5000);
	const results = await Promise.all([svc.checkDeposit(a), svc.checkDeposit(b)]);
	assert.deepEqual(
		results.map((r) => r.status),
		["review", "missing"],
	);
	await svc.reviewDeposit(await svc.get(a.id), "staff", false);
	assert.equal((await svc.checkDeposit(a)).status, "missing");
	assert.equal((await svc.checkDeposit(b)).status, "review");
});

test("a deal can't be cancelled once the deposit arrived", async () => {
	const deal = await toDeposit();
	wallet.add(deal.depositAmount);
	await assert.rejects(service.cancel(deal, "seller"));
	assert.equal(await state(deal), "DEPOSIT");
});

test("cancelling with outdated information is refused", async () => {
	const sale = await newSale();
	const created = await service.create(sale, "pshost", "x", true);
	const old = await service.acceptAsBuyer(created, buyerTerms);
	await service.acceptAsSeller(old, sellerTerms);
	await assert.rejects(service.cancel(old, "buyer"));
});

test("simultaneous clicks start only one transfer", async () => {
	const ready = await toReady();
	const results = await Promise.allSettled([
		service.startPayout(ready.id, "a"),
		service.startPayout(ready.id, "b"),
		service.startPayout(ready.id, "c", true),
	]);
	assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
	assert.equal(wallet.transfers.length, 1);
});

test("an unclear transfer isn't repeated, a rejected one can be", async () => {
	const ready = await toReady();
	wallet.result = { status: "unclear", reason: "timeout" };
	await service.startPayout(ready.id, "bot");
	assert.equal(await state(ready), "PAYOUT_SENT");
	await assert.rejects(service.startPayout(ready.id, "staff"));
	await assert.rejects(service.startPayout(ready.id, "staff", true));
	assert.equal(wallet.transfers.length, 1);

	const second = await toReady(60);
	wallet.result = { status: "rejected", reason: "404" };
	await service.startPayout(second.id, "bot");
	assert.equal(await state(second), "PAYOUT_READY");
	wallet.result = { status: "sent" };
	assert.equal((await service.startPayout(second.id, "staff")).status, "sent");
});

test("a retry finds a payout that already went through", async () => {
	const ready = await toReady();
	await service.startPayout(ready.id, "bot");
	await prisma.middlemanDeals.update({
		where: { id: ready.id },
		data: { payoutStartedAt: new Date(0) },
	});
	wallet.add(-ready.amount, "Przelew środków do Jan");
	await assert.rejects(service.startPayout(ready.id, "staff", true));
	assert.equal(await state(ready), "COMPLETED");
	assert.equal(wallet.transfers.length, 1);
});

test("refunds go to the seller's locked account", async () => {
	const deal = await toFunded();
	const ready = await service.queuePayout(deal, ["FUNDED"], "seller", "b");
	await service.startPayout(ready.id, "bot");
	assert.deepEqual(wallet.transfers[0], {
		email: "seller@example.com",
		amount: ready.depositAmount,
	});
	wallet.add(-ready.depositAmount, "Przelew środków do Ola");
	assert.equal((await service.settlePayouts())[0].state, "REFUNDED");
});

test("confirmation emails must match both the account and amount", async () => {
	const ready = await toReady();
	await service.startPayout(ready.id, "bot");
	const amount = ready.amount;
	assert.equal(
		(await service.matchPayout("pshost", "Buyer@example.com", amount)).id,
		ready.id,
	);
	assert.equal(
		await service.matchPayout("pshost", "evil@example.com", amount),
		undefined,
	);
	assert.equal(
		await service.matchPayout("pshost", "buyer@example.com", amount + 1),
		undefined,
	);
});

test("invalid terms are refused", async () => {
	await assert.rejects(async () =>
		service.create(await newSale(5), "pshost", "x", false),
	);
	await assert.rejects(async () =>
		service.create(await newSale(1000), "pshost", "x", true),
	);
	const deal = await service.create(await newSale(), "pshost", "x", true);
	await assert.rejects(async () =>
		service.acceptAsBuyer(deal, { ...buyerTerms, buyerAccount: "2137" }),
	);
	const accepted = await service.acceptAsBuyer(deal, buyerTerms);
	await assert.rejects(async () =>
		service.acceptAsSeller(accepted, {
			...sellerTerms,
			sellerAccount: "BUYER@example.com",
		}),
	);
});

test("the fee is 0.01-0.15 and is free again after a finished deal", async () => {
	const deals = [];
	for (let i = 0; i < 15; i++) {
		deals.push(await service.create(await newSale(), "pshost", "x", true));
	}
	assert.deepEqual(
		deals.map((d) => d.depositAmount - d.amount),
		Array.from({ length: 15 }, (_, i) => i + 1),
	);
	const sale = await newSale();
	await assert.rejects(service.create(sale, "pshost", "x", true));
	const set = (data) =>
		prisma.middlemanDeals.update({ where: { id: deals[4].id }, data });
	// Cancelled after the seller could have paid: still reserved.
	await set({
		state: "CANCELLED",
		baselineAt: new Date(),
		finishedAt: new Date(),
	});
	await assert.rejects(service.create(sale, "pshost", "x", true));
	await set({ state: "COMPLETED" });
	const next = await service.create(sale, "pshost", "x", true);
	assert.equal(next.depositAmount, 5005);
});

test("an administrator's deal has no fee and staff check the deposit", async () => {
	const sale = await newSale();
	const deal = await service.create(sale, "pshost", "x", false);
	assert.equal(deal.depositAmount, deal.amount);
	const accepted = await service.acceptAsBuyer(deal, buyerTerms);
	const waiting = await service.acceptAsSeller(accepted, sellerTerms);
	assert.equal((await service.checkDeposit(waiting)).status, "review");
	assert.equal(await state(deal), "DEPOSIT_REVIEW");
});

test("hostings without an API never get a deal in the bot", async () => {
	for (const provider of ["icehost", "ivhost", "pukawka"]) {
		for (const automatic of [true, false]) {
			const sale = await newSale();
			await assert.rejects(service.create(sale, provider, "x", automatic));
		}
	}
});

test("equal payouts run one after another", async () => {
	const first = await toReady();
	const second = await toReady();
	await service.startPayout(first.id, "bot");
	await assert.rejects(service.startPayout(second.id, "bot"));
	assert.equal(await service.nextQueuedPayout(), undefined);
	wallet.add(-first.amount, "Przelew środków do Jan");
	assert.deepEqual(
		(await service.settlePayouts()).map((d) => d.id),
		[first.id],
	);
	assert.equal((await service.nextQueuedPayout()).id, second.id);
	await service.startPayout(second.id, "bot");
	// The first deal's history entry can't complete the second one.
	assert.deepEqual(await service.settlePayouts(), []);
	assert.equal(await service.nextQueuedPayout(), undefined);
});

const draft = (amount, dealId, recipient = "any@example.com") =>
	service.draftTransfer("admin", "pshost", recipient, amount, dealId);

test("a staff transfer can only use wPLN that isn't held for deals", async () => {
	await toFunded(50);
	// 100 wPLN of our own + 50.01 held.
	assert.equal(await service.heldFunds("pshost"), 5001);
	const tooMuch = await draft(10_100);
	await assert.rejects(service.confirmTransfer(tooMuch.id, "admin"), /wolnych/);
	const ok = await draft(10_000);
	const { result } = await service.confirmTransfer(ok.id, "admin");
	assert.equal(result.status, "sent");
	assert.deepEqual(wallet.transfers, [
		{ email: "any@example.com", amount: 10_000 },
	]);
	// Started transfers are reserved too.
	const another = await draft(1000);
	await assert.rejects(service.confirmTransfer(another.id, "admin"), /wolnych/);
});

test("a staff transfer is confirmed once, in time and by its author", async () => {
	const transfer = await draft(1000);
	await assert.rejects(service.confirmTransfer(transfer.id, "other"));
	const results = await Promise.allSettled([
		service.confirmTransfer(transfer.id, "admin"),
		service.confirmTransfer(transfer.id, "admin"),
	]);
	assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
	assert.equal(wallet.transfers.length, 1);
	const old = await draft(1100);
	await prisma.middlemanTransfers.update({
		where: { id: old.id },
		data: { createdAt: new Date(0) },
	});
	await assert.rejects(service.confirmTransfer(old.id, "admin"));
	await assert.rejects(draft(1000, undefined, "2137"), /adres email/);
	await assert.rejects(draft(999));
	await assert.rejects(service.draftTransfer("a", "icehost", "1", 1000));
});

test("a staff transfer can't be mistaken for a deal's payout", async () => {
	const ready = await toReady(50);
	const transfer = await draft(5000);
	await service.confirmTransfer(transfer.id, "admin");
	await assert.rejects(service.startPayout(ready.id, "bot"));
	assert.ok(await service.matchTransfer("pshost", "ANY@example.com", 5000));
	assert.equal(
		await service.matchTransfer("pshost", "evil@example.com", 5000),
		undefined,
	);
	wallet.add(-5000, "Przelew środków do Ola");
	assert.deepEqual(await service.settlePayouts(), []);
	assert.equal((await service.nextQueuedPayout()).id, ready.id);
	await service.startPayout(ready.id, "bot");
	assert.deepEqual(await service.settlePayouts(), []);
	assert.equal(await state(ready), "PAYOUT_SENT");
});

test("staff can replace the payout account only before the payout", async () => {
	const ready = await toReady();
	const change = await draft(ready.amount, ready.id, "fixed@example.com");
	const { deal, result } = await service.confirmTransfer(change.id, "admin");
	assert.equal(result, undefined);
	assert.equal(service.payoutAccount(deal), "fixed@example.com");
	const late = await draft(ready.amount, ready.id, "late@example.com");
	await service.startPayout(ready.id, "admin");
	assert.equal(wallet.transfers[0].email, "fixed@example.com");
	await assert.rejects(service.confirmTransfer(late.id, "admin"));
	assert.ok(
		(await service.events(ready.id)).some(
			(e) => e.event === "PAYOUT_ACCOUNT_CHANGED" && e.actorId === "admin",
		),
	);
});

const skillFunded = async (amount) => {
	const sale = await newSale(amount);
	let deal = await service.create(sale, "skillhost", sale.buyerId, true);
	deal = await service.acceptAsBuyer(deal, {
		...buyerTerms,
		buyerAccount: "111",
	});
	deal = await service.acceptAsSeller(deal, {
		...sellerTerms,
		sellerAccount: "222",
	});
	skill.add(deal.depositAmount);
	assert.equal((await service.checkDeposit(deal)).status, "funded");
	return service.get(deal.id);
};
const skillReady = async (amount) =>
	service.queuePayout(await skillFunded(amount), ["FUNDED"], "buyer", "x");

test("SkillHost deals run on their own wallet and need an account ID", async () => {
	const sale = await newSale();
	const deal = await service.create(sale, "skillhost", "x", true);
	for (const buyerAccount of ["a@example.com", "0", "12 3", "1e5", "12556"]) {
		assert.throws(() =>
			service.acceptAsBuyer(deal, { ...buyerTerms, buyerAccount }),
		);
	}
	const small = await newSale(4);
	await assert.rejects(service.create(small, "skillhost", "x", true), /od 5/);

	const ready = await skillReady(60);
	assert.equal((await service.startPayout(ready.id, "x")).status, "sent");
	assert.deepEqual(skill.transfers, [{ email: "111", amount: 6000 }]);
	assert.equal(wallet.transfers.length, 0);
	assert.equal(await service.heldFunds("pshost"), 0);
	assert.ok(await service.matchPayout("skillhost", "111", 6000));
	assert.ok(!(await service.matchPayout("pshost", "111", 6000)));

	// An equal psHost transfer must not finish a SkillHost deal.
	wallet.add(-6000);
	await service.settlePayouts();
	assert.equal(await state(ready), "PAYOUT_SENT");
	skill.add(-6000);
	await service.settlePayouts();
	assert.equal(await state(ready), "COMPLETED");
});

test("SkillHost payouts wait for each other, psHost ones don't wait for them", async () => {
	const first = await skillReady(50);
	const second = await skillReady(70);
	await service.startPayout(first.id, "x");
	await assert.rejects(service.startPayout(second.id, "x"), /inny przelew/);
	assert.equal(skill.transfers.length, 1);
	assert.equal(await service.nextQueuedPayout(), undefined);
	const other = await toReady(50);
	assert.equal((await service.startPayout(other.id, "x")).status, "sent");

	const draft = await service.draftTransfer("a", "skillhost", "333", 500);
	await assert.rejects(service.confirmTransfer(draft.id, "a"), /inny przelew/);

	// After the link expires, only equal amounts stay blocked.
	await prisma.middlemanDeals.update({
		where: { id: first.id },
		data: { payoutStartedAt: new Date(Date.now() - 4 * 60 * 60 * 1000) },
	});
	assert.equal((await service.nextQueuedPayout()).id, second.id);
	assert.equal((await service.startPayout(second.id, "x")).status, "sent");
});

test("one broken API doesn't stop payouts on the other hosting", async () => {
	const ready = await skillReady(50);
	await service.startPayout(ready.id, "x");
	const other = await toReady(50);
	await service.startPayout(other.id, "x");
	skill.add(-5000);
	wallet.snapshot = async () => {
		throw new Error("offline");
	};
	const settled = await service.settlePayouts();
	assert.deepEqual(
		settled.map((d) => d.id),
		[ready.id],
	);
});

test("a purchase on SkillHost doesn't count as a payout or a deposit", async () => {
	const ready = await skillReady(50);
	await service.startPayout(ready.id, "x");
	skill.add(-5000);
	skill.entries.at(-1).isOther = true;
	await service.settlePayouts();
	assert.equal(await state(ready), "PAYOUT_SENT");
});

test("SkillHost history keeps the order of transfers from the same second", () => {
	const time = "2026-12-11T17:03:38+00:00";
	const item = (id, value, description = "log.transferWpln") => ({
		id,
		value,
		description,
		time,
	});
	const older = parseTransactions([item(1, 50.07)]);
	const all = parseTransactions([
		item(3, -5, "log.payment.serverPayment"),
		item(2, -50),
		item(1, 50.07),
	]);
	assert.deepEqual(all[0], older[0]);
	assert.deepEqual(
		all.map((e) => [e.id, e.timestamp - all[0].timestamp, e.amount, e.isOther]),
		[
			["skillhost|1", 0, 5007, false],
			["skillhost|2", 1, -5000, false],
			["skillhost|3", 2, -500, true],
		],
	);
	assert.throws(() => parseTransactions(undefined));
	assert.throws(() => parseTransactions([{ id: 1, value: "5", time }]));
});

test("only clear SkillHost refusals allow another attempt", () => {
	assert.equal(transferResult(202, {}).status, "sent");
	assert.equal(transferResult(401, {}).status, "rejected");
	assert.equal(
		transferResult(422, { code: "recipient_vat_rate" }).status,
		"rejected",
	);
	assert.match(
		transferResult(400, { code: "amount_too_large", max: 1000 }).reason,
		/maks\. 1000 wPLN/,
	);
	for (const [status, code] of [
		[500, undefined],
		[409, "duplicate_request"],
		[503, undefined],
		[400, "toString"],
	]) {
		assert.equal(transferResult(status, { code }).status, "unclear");
	}
});

test("SkillHost confirmation emails are parsed strictly", async () => {
	const link =
		"https://panel.skillhost.pl/panel/konto/potwierdz_transfer/abc_D-1/";
	const parse = (amount, url = link) =>
		SkillHost.parseTransferMail({
			text: `Kwota: ${amount} wPLN\nOdbiorca (ID): 222\n\nZakończ transfer: ${url}\n`,
		});
	assert.deepEqual(await parse("5,00"), {
		provider: "skillhost",
		account: "222",
		amount: 5,
		acceptUrl: link,
	});
	assert.equal((await parse("100,07")).amount, 100.07);
	assert.equal((await parse("1 250,07")).amount, 1250.07);
	assert.equal((await parse("1\u00a0250,00")).amount, 1250);
	for (const bad of ["1.250,00", "5,0", "-5,00", "12 50,00"]) {
		await assert.rejects(parse(bad));
	}
	await assert.rejects(
		parse("5,00", link.replace("skillhost.pl", "skillhost.pl.evil.com")),
	);
});
