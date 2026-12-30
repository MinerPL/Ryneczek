import {
	ButtonInteraction,
	ButtonStyle,
	GuildMemberRoleManager,
	LabelBuilder,
	MessageFlags,
	ModalBuilder,
	ModalSubmitInteraction,
	StringSelectMenuBuilder,
	StringSelectMenuOptionBuilder,
	TextInputBuilder,
	TextInputStyle,
} from "discord.js";
import Ryneczek from "#client";
import type { MiddlemanDeals } from "#prisma";
import { payout } from "#utils/middleman/flow";
import {
	formatAmount,
	parseAmount,
	SAFE_METHODS,
} from "#utils/middleman/logic";
import {
	buttons,
	code,
	codeBlock,
	dealChannel,
	sendPanel,
} from "#utils/middleman/panel";
import { DealError } from "#utils/middleman/service";

type Role = "buyer" | "seller" | "staff";

const ALLOWED: Record<string, Role[]> = {
	terms: ["buyer"],
	accept: ["seller"],
	cancel: ["buyer", "seller", "staff"],
	cancelyes: ["buyer", "seller", "staff"],
	sent: ["seller"],
	depositok: ["staff"],
	depositbad: ["staff"],
	pay: ["buyer"],
	paid: ["buyer"],
	refund: ["buyer"],
	refundyes: ["buyer"],
	received: ["seller"],
	receivedyes: ["seller"],
	notreceived: ["seller"],
	help: ["buyer", "seller"],
	rulebuyer: ["staff"],
	rulebuyeryes: ["staff"],
	ruleseller: ["staff"],
	ruleselleryes: ["staff"],
	paidout: ["staff"],
	paidoutyes: ["staff"],
	info: ["staff"],
};

const CONFIRMATIONS: Record<string, string> = {
	cancel: "Czy na pewno chcesz anulować tę transakcję?",
	refund:
		"Czy na pewno rezygnujesz? wPLN wrócą do sprzedającego. **Nie klikaj, jeśli już zapłaciłeś/aś!**",
	received:
		"Czy na pewno pełna kwota jest już na Twoim koncie, a dane płatnika się zgadzają? **Tego nie da się cofnąć.**",
	rulebuyer: "Czy na pewno wypłacić wPLN **kupującemu**?",
	ruleseller: "Czy na pewno zwrócić wPLN **sprzedającemu**?",
	paidout: "Czy na pewno przelew został już wykonany w panelu hostingu?",
};

const input = (
	id: string,
	label: string,
	placeholder: string,
	options: { value?: string; long?: boolean } = {},
) => {
	const field = new TextInputBuilder()
		.setCustomId(id)
		.setPlaceholder(placeholder)
		.setStyle(options.long ? TextInputStyle.Paragraph : TextInputStyle.Short)
		.setMaxLength(options.long ? 500 : 100)
		.setRequired(true);
	if (options.value) {
		field.setValue(options.value.slice(0, 100));
	}
	return new LabelBuilder().setLabel(label).setTextInputComponent(field);
};

const accountLabel = (provider: string) =>
	provider === "pshost"
		? "Email Twojego konta psHost"
		: provider === "skillhost"
			? "ID Twojego konta SkillHost (same cyfry)"
			: "Email lub ID Twojego konta w hostingu";

/** Errors after a modal must be shown in the modal's reply. */
const openModals = new WeakMap<ButtonInteraction, ModalSubmitInteraction>();

async function askModal(
	client: Ryneczek,
	interaction: ButtonInteraction,
	title: string,
	fields: LabelBuilder[],
): Promise<ModalSubmitInteraction | null> {
	const modal = await client.useModal(
		interaction,
		new ModalBuilder()
			// Must not start with "mm_", which is reserved for buttons.
			.setCustomId(`mmmodal_${interaction.id}`)
			.setTitle(title)
			.addLabelComponents(...fields)
			.toJSON(),
		client.ms("10m"),
	);
	if (modal) {
		openModals.set(interaction, modal);
		await modal.deferReply({ flags: MessageFlags.Ephemeral });
	}
	return modal;
}

export async function run(client: Ryneczek, interaction: ButtonInteraction) {
	try {
		await handle(client, interaction);
	} catch (error) {
		if (!(error instanceof DealError)) {
			console.error("Middleman error:", error);
			client.Sentry?.captureException(error);
		}
		const content =
			error instanceof DealError
				? error.message
				: "Wystąpił błąd. Spróbuj ponownie lub wezwij administrację.";
		const target = openModals.get(interaction) ?? interaction;
		await (target.deferred || target.replied
			? target.editReply({ content })
			: target.reply({ content, flags: MessageFlags.Ephemeral })
		).catch(() => null);
	}
}

async function handle(client: Ryneczek, interaction: ButtonInteraction) {
	const [, action, id] = interaction.customId.split("_");
	const deal = await client.middleman.get(Number(id) || 0);
	const reject = (content: string) =>
		interaction.reply({ content, flags: MessageFlags.Ephemeral });

	if (!deal || deal.channelId !== interaction.channelId || !ALLOWED[action]) {
		return reject("Nie znaleziono tej transakcji!");
	}

	const user = interaction.user.id;
	const isParty = [deal.buyerId, deal.sellerId].includes(user);
	const role: Role | null =
		user === deal.buyerId
			? "buyer"
			: user === deal.sellerId
				? "seller"
				: (interaction.member.roles as GuildMemberRoleManager).cache.has(
							client.config.admin_role,
						)
					? "staff"
					: null;

	if (!role || !ALLOWED[action].includes(role)) {
		return reject(
			isParty && ALLOWED[action].includes("staff")
				? "Nie możesz rozstrzygać własnej transakcji!"
				: "Ten przycisk nie jest dla Ciebie!",
		);
	}

	if (CONFIRMATIONS[action]) {
		return interaction.reply({
			content: CONFIRMATIONS[action],
			components: [
				buttons(deal.id, [
					[`${action}yes`, "Tak, potwierdzam", ButtonStyle.Danger],
				]),
			],
			flags: MessageFlags.Ephemeral,
		});
	}

	if (action === "terms") {
		return buyerTerms(client, interaction, deal);
	}
	if (action === "accept") {
		return sellerTerms(client, interaction, deal);
	}
	if (action === "sent") {
		return depositSent(client, interaction, deal);
	}

	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	const done = (content = "Gotowe!") => interaction.editReply({ content });
	const { middleman } = client;

	switch (action) {
		case "cancelyes": {
			if (deal.state === "DEPOSIT" && role === "buyer") {
				return done(
					"Sprzedający mógł już wysłać wPLN. Poproś go o anulowanie lub wezwij administrację.",
				);
			}
			await sendPanel(client, await middleman.cancel(deal, user));
			return done();
		}
		case "depositok":
		case "depositbad": {
			await sendPanel(
				client,
				await middleman.reviewDeposit(deal, user, action === "depositok"),
			);
			return done();
		}
		case "pay": {
			// From now on, the seller can't get a refund without the buyer or staff.
			const paying = await middleman.move(
				deal,
				["FUNDED", "PAYING"],
				"PAYING",
				user,
			);
			return done(
				`**Kwota:** ${formatAmount(paying.price)} zł\n**Metoda:** ${paying.paymentMethod}\n**Tytuł płatności:** \`Ryneczek ${paying.id}\`\n**Dane sprzedającego:**${codeBlock(paying.paymentDetails)}\nZapłać z konta: ${code(paying.payerName)}. Potem kliknij „Zapłaciłem”.`,
			);
		}
		case "paid": {
			if (deal.state === "FUNDED") {
				return done("Najpierw kliknij „Chcę zapłacić”.");
			}
			await sendPanel(
				client,
				await middleman.move(deal, ["PAYING"], "PAID", user, {
					paidAt: new Date(),
				}),
			);
			return done();
		}
		case "refundyes": {
			await payout(
				client,
				await middleman.queuePayout(deal, ["FUNDED", "PAYING"], "seller", user),
			);
			return done();
		}
		case "receivedyes": {
			await payout(
				client,
				await middleman.queuePayout(deal, ["PAID"], "buyer", user),
			);
			return done();
		}
		case "notreceived": {
			await sendPanel(
				client,
				await middleman.move(deal, ["PAID"], "DISPUTED", user),
			);
			return done();
		}
		case "help": {
			if (deal.state === "DEPOSIT") {
				await middleman.log(deal.id, user, "HELP");
				await (await dealChannel(client, deal))?.send({
					content: `<@&${client.config.admin_role}>, <@${user}> prosi o pomoc przy transakcji #${deal.id}.`,
					allowedMentions: { roles: [client.config.admin_role] },
				});
				return done("Administracja została wezwana.");
			}
			await sendPanel(
				client,
				await middleman.move(deal, ["FUNDED", "PAYING"], "DISPUTED", user),
			);
			return done("Administracja została wezwana.");
		}
		case "rulebuyeryes":
		case "ruleselleryes": {
			await payout(
				client,
				await middleman.queuePayout(
					deal,
					["DISPUTED"],
					action === "rulebuyeryes" ? "buyer" : "seller",
					user,
				),
			);
			return done();
		}
		case "paidoutyes": {
			await sendPanel(client, await middleman.confirmManualPayout(deal, user));
			return done();
		}
		case "info": {
			const events = (await middleman.events(deal.id))
				.map(
					(e) =>
						`${e.createdAt.toISOString().slice(0, 19)} ${e.actorId} ${e.event} ${e.details ?? ""}`,
				)
				.join("\n");
			return done(
				`**Stan:** ${deal.state}\n**Kupujący:** <@${deal.buyerId}> ${code(deal.buyerAccount)}\n**Sprzedający:** <@${deal.sellerId}> ${code(deal.sellerAccount)}\n**Płatnik:** ${code(deal.payerName)}\n**Dane do płatności:**${codeBlock(deal.paymentDetails)}\n**Historia:**${codeBlock(events.slice(-900))}`,
			);
		}
	}
}

async function buyerTerms(
	client: Ryneczek,
	interaction: ButtonInteraction,
	deal: MiddlemanDeals,
) {
	const sale = await client.prisma.sales.findUnique({
		where: { id: deal.saleId },
		include: { offert: true },
	});
	const offered = sale.offert.paymentMethod.split(",").map((m) => m.trim());
	const methods = SAFE_METHODS.filter((method) => offered.includes(method));

	const modal = await askModal(client, interaction, "Warunki transakcji", [
		new LabelBuilder()
			.setLabel("Metoda płatności")
			.setStringSelectMenuComponent(
				new StringSelectMenuBuilder()
					.setCustomId("method")
					.setRequired(true)
					.addOptions(
						methods.map((method) =>
							new StringSelectMenuOptionBuilder()
								.setLabel(method)
								.setValue(method),
						),
					),
			),
		input(
			"account",
			accountLabel(deal.provider),
			"Tu wyślemy wPLN, sprawdź dokładnie!",
			{ value: sale.buyerAccount ?? undefined },
		),
		input(
			"payer",
			"Kto płaci? (imię i nazwisko lub nick)",
			"Dane widoczne u sprzedającego przy płatności",
		),
	]);
	if (!modal) {
		return;
	}
	const method = modal.fields.getStringSelectValues("method")[0];
	if (!methods.includes(method)) {
		throw new DealError("Nieprawidłowa metoda płatności.");
	}
	const updated = await client.middleman.acceptAsBuyer(deal, {
		paymentMethod: method,
		buyerAccount: modal.fields.getTextInputValue("account").trim(),
		payerName: modal.fields.getTextInputValue("payer").trim(),
	});
	await sendPanel(client, updated);
	await modal.editReply({ content: "Warunki zaakceptowane!" });
}

async function sellerTerms(
	client: Ryneczek,
	interaction: ButtonInteraction,
	deal: MiddlemanDeals,
) {
	const modal = await askModal(client, interaction, "Akceptacja warunków", [
		input(
			"details",
			`Dane do płatności (${deal.paymentMethod})`.slice(0, 45),
			"np. numer konta lub telefonu oraz imię i nazwisko",
			{ long: true },
		),
		input(
			"account",
			accountLabel(deal.provider),
			"Z tego konta wyślesz wPLN; tu trafi ewentualny zwrot",
		),
	]);
	if (!modal) {
		return;
	}
	const updated = await client.middleman.acceptAsSeller(deal, {
		paymentDetails: modal.fields.getTextInputValue("details").trim(),
		sellerAccount: modal.fields.getTextInputValue("account").trim(),
	});
	await sendPanel(client, updated);
	await modal.editReply({ content: "Warunki zaakceptowane!" });
}

async function depositSent(
	client: Ryneczek,
	interaction: ButtonInteraction,
	deal: MiddlemanDeals,
) {
	const modal = await askModal(client, interaction, "Potwierdzenie wpłaty", [
		input(
			"amount",
			"Ile wPLN wysłałeś/aś?",
			`np. ${formatAmount(deal.depositAmount)}`,
		),
	]);
	if (!modal) {
		return;
	}
	const amount = parseAmount(modal.fields.getTextInputValue("amount"));
	if (amount !== deal.depositAmount) {
		throw new DealError(
			`Kwota się nie zgadza. Wymagane jest dokładnie ${formatAmount(deal.depositAmount)} wPLN. Jeżeli wysłałeś/aś inną kwotę, wezwij administrację.`,
		);
	}

	const result = await client.middleman.checkDeposit(deal);
	if (result.status === "missing") {
		return modal.editReply({
			content:
				"Nie widzimy jeszcze tej wpłaty. Upewnij się, że przelew został potwierdzony linkiem z maila, i spróbuj ponownie za chwilę.",
		});
	}
	if (result.status === "mismatch") {
		return modal.editReply({
			content:
				"Stan konta nie zgadza się z historią. Spróbuj ponownie za chwilę lub wezwij administrację.",
		});
	}
	await sendPanel(client, await client.middleman.get(deal.id));
	if (result.status === "review") {
		await (await dealChannel(client, deal))?.send({
			content: `Znaleziona wpłata: ${code(result.sender)}`,
		});
	}
	await modal.editReply({ content: "Dziękujemy, wpłata została zgłoszona!" });
}
