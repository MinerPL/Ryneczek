import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	ContainerBuilder,
	Message,
	MessageFlags,
	TextChannel,
	TextDisplayBuilder,
} from "discord.js";
import Ryneczek from "#client";
import type { MiddlemanDeals } from "#prisma";
import { HOSTINGS, Provider } from "#utils/middleman/hostings";
import { formatAmount, payoutAmount } from "#utils/middleman/logic";
import { setButtons } from "#utils/setButtons";

type ButtonSpec = [action: string, label: string, style?: ButtonStyle];

export const code = (value: string | null) =>
	`\`${(value ?? "brak").replace(/[`\n]/g, " ").trim() || "brak"}\``;
export const codeBlock = (value: string | null) =>
	`\`\`\`\n${(value ?? "brak").replace(/`/g, "'")}\n\`\`\``;

export const buttons = (dealId: number, specs: ButtonSpec[]) =>
	new ActionRowBuilder<ButtonBuilder>().addComponents(
		specs.map(([action, label, style]) =>
			new ButtonBuilder()
				.setCustomId(`mm_${action}_${dealId}`)
				.setLabel(label)
				.setStyle(style ?? ButtonStyle.Secondary),
		),
	);

const HELP: ButtonSpec = ["help", "Wezwij administrację"];
const INFO: ButtonSpec = ["info", "Szczegóły (administracja)"];

const view = (
	deal: MiddlemanDeals,
	adminRole: string,
	hasApi: boolean,
): { ping: string; text: string; actions: ButtonSpec[] } => {
	const buyer = `<@${deal.buyerId}>`;
	const seller = `<@${deal.sellerId}>`;
	const staff = `<@&${adminRole}>`;
	const hosting = HOSTINGS[deal.provider as Provider];
	const amount = `${formatAmount(deal.amount)} wPLN`;
	const deposit = `${formatAmount(deal.depositAmount)} wPLN`;
	const payout = `${formatAmount(payoutAmount(deal))} wPLN`;
	const fee = deal.depositAmount - deal.amount;
	const price = `${formatAmount(deal.price)} zł`;
	const terms = `**Middleman:** ${deal.automatic ? "automatyczny" : "administrator"}\n**Hosting:** ${hosting.name}\n**Kupujący otrzyma:** ${amount}\n**Cena:** ${price}\n**Opłata:** ${fee ? `${formatAmount(fee)} wPLN (dopłaca sprzedający, razem wysyła ${deposit})` : "brak"}`;

	switch (deal.state) {
		case "TERMS":
			return {
				ping: buyer,
				text: `## Middleman #${deal.id}: warunki\n${terms}\n\n${buyer}, sprawdź warunki, wybierz metodę płatności i podaj konto, na które mamy wysłać wPLN. **Później nie będzie można ich zmienić.**\n\n-# Administracja nigdy nie prosi o wpłaty w wiadomościach prywatnych.`,
				actions: [
					["terms", "Akceptuję warunki", ButtonStyle.Success],
					["cancel", "Anuluj", ButtonStyle.Danger],
				],
			};
		case "SELLER_APPROVAL":
			return {
				ping: seller,
				text: `## Middleman #${deal.id}: akceptacja sprzedającego\n${terms}\n**Metoda płatności:** ${deal.paymentMethod}\n**Płatnik:** ${code(deal.payerName)}\n**Konto kupującego:** ||${code(deal.buyerAccount)}||\n\n${seller}, jeżeli akceptujesz warunki, podaj dane do płatności oraz swoje konto na wypadek zwrotu.`,
				actions: [
					["accept", "Akceptuję warunki", ButtonStyle.Success],
					["cancel", "Anuluj", ButtonStyle.Danger],
				],
			};
		case "DEPOSIT":
			return {
				ping: seller,
				text: `## Middleman #${deal.id}: wpłata\n${seller}, wyślij **dokładnie ${deposit}** na konto ${code(hosting.account)} w ${hosting.name}, a potem kliknij „Wysłałem”.${deal.uniqueAmount ? "\n\n**Grosze są ważne!** To opłata za automatyczną obsługę. Dzięki niej system rozpoznaje Twoją wpłatę." : ""}\n\n${buyer}, **jeszcze nic nie płać**. Napiszemy, gdy wPLN będą zabezpieczone.`,
				actions: [
					["sent", "Wysłałem", ButtonStyle.Success],
					["cancel", "Anuluj", ButtonStyle.Danger],
					HELP,
				],
			};
		case "DEPOSIT_REVIEW":
			return {
				ping: staff,
				text: `## Middleman #${deal.id}: sprawdzanie wpłaty\n${staff}, sprawdźcie, czy ${deposit} na pewno wysłał ${seller}.\n**Konto podane przez sprzedającego:** ||${code(deal.sellerAccount)}||\n\n${buyer}, **jeszcze nic nie płać**.`,
				actions: [
					["depositok", "Wpłata poprawna", ButtonStyle.Success],
					["depositbad", "To nie ta wpłata", ButtonStyle.Danger],
					INFO,
				],
			};
		case "FUNDED":
			return {
				ping: buyer,
				text: `## Middleman #${deal.id}: płatność\n✅ **${amount} jest zabezpieczone u pośrednika.**\n\n${buyer}, kliknij „Chcę zapłacić”, aby zobaczyć dane do płatności (${price}, ${deal.paymentMethod}). Po zapłaceniu kliknij „Zapłaciłem”.`,
				actions: [
					["pay", "Chcę zapłacić", ButtonStyle.Primary],
					["paid", "Zapłaciłem", ButtonStyle.Success],
					["refund", "Rezygnuję z zakupu", ButtonStyle.Danger],
					HELP,
				],
			};
		case "PAID":
			return {
				ping: seller,
				text: `## Middleman #${deal.id}: potwierdzenie płatności\n${buyer} zgłasza, że zapłacił(a) ${price} (${deal.paymentMethod}).\n\n${seller}, sprawdź **bezpośrednio w banku lub aplikacji**, czy otrzymałeś/aś pełną kwotę, a płatnik to ${code(deal.payerName)}. Nie ufaj zrzutom ekranu. Jeżeli coś się nie zgadza, kliknij „Nie otrzymałem”.`,
				actions: [
					["received", "Otrzymałem", ButtonStyle.Success],
					["notreceived", "Nie otrzymałem", ButtonStyle.Danger],
				],
			};
		case "DISPUTED":
			return {
				ping: `${staff} ${buyer} ${seller}`,
				text: `## Middleman #${deal.id}: spór\n🔒 **${deposit} jest zamrożone** do decyzji administracji.\n\n${buyer}, ${seller}, wyślijcie tutaj dowody (np. potwierdzenie przelewu lub historię konta).`,
				actions: [
					["rulebuyer", "Wypłać kupującemu", ButtonStyle.Primary],
					["ruleseller", "Zwróć sprzedającemu", ButtonStyle.Danger],
					INFO,
				],
			};
		case "PAYOUT_READY":
			return {
				ping: staff,
				text: `## Middleman #${deal.id}: wypłata\n${staff}, ${payout} czeka na wypłatę dla ${deal.payoutTarget === "seller" ? `${seller} (zwrot)` : buyer}.\n**Konto:** ||${code(deal.payoutAccount ?? (deal.payoutTarget === "seller" ? deal.sellerAccount : deal.buyerAccount))}${deal.payoutAccount ? " (zmienione przez administrację)" : ""}||\n\n${hasApi ? `Użyj \`/transfer hosting:${hosting.name} amount:${formatAmount(payoutAmount(deal))}\`. Przycisku użyj tylko, jeśli przelew został już wykonany ręcznie.` : "Wyślij środki w panelu hostingu, a potem kliknij przycisk."}`,
				actions: [["paidout", "Wypłacono ręcznie", ButtonStyle.Success], INFO],
			};
		case "PAYOUT_SENT":
			return {
				ping: staff,
				text: `## Middleman #${deal.id}: wypłata w toku\nZlecono przelew ${payout}. ${staff}, potwierdźcie go linkiem z kanału powiadomień. Transakcja zakończy się automatycznie, gdy przelew pojawi się w historii ${hosting.name}.${deal.provider === "skillhost" ? "\n\n⚠️ Link działa 2 godziny. Nowy przelew zlecony w panelu SkillHost go anuluje." : ""}`,
				actions: [INFO],
			};
		case "COMPLETED":
			return {
				ping: `${buyer} ${seller}`,
				text: `## Middleman #${deal.id}: zakończono\n✅ ${amount} wysłano do ${buyer}. Dziękujemy! Kanał zostanie zamknięty za około 10 minut.`,
				actions: [],
			};
		case "REFUNDED":
			return {
				ping: `${buyer} ${seller}`,
				text: `## Middleman #${deal.id}: zwrot\n↩️ ${payout} zwrócono do ${seller}. Kanał zostanie zamknięty za około 10 minut.`,
				actions: [],
			};
		default:
			return {
				ping: `${buyer} ${seller}`,
				text: `## Middleman #${deal.id}: anulowano\nTransakcja z pośrednikiem została anulowana. **Nie wysyłajcie już żadnych środków.**`,
				actions: [],
			};
	}
};

export async function dealChannel(client: Ryneczek, deal: MiddlemanDeals) {
	return (await client.channels
		.fetch(deal.channelId)
		.catch(() => null)) as TextChannel | null;
}

/** Turns off the buttons of earlier steps and the request button. */
async function retirePanels(
	client: Ryneczek,
	channel: TextChannel,
	deal: MiddlemanDeals,
	current: Message,
) {
	// The request button is in the first messages, the last panel in the newest.
	const pages = await Promise.all([
		channel.messages.fetch({ after: channel.id, limit: 10 }),
		channel.messages.fetch({ before: current.id, limit: 100 }),
	]);
	const older = new Map(
		pages
			.flatMap((page) => [...page.values()])
			.filter(
				(m) =>
					m.author.id === client.user.id && BigInt(m.id) < BigInt(current.id),
			)
			.map((m) => [m.id, m]),
	);
	const results = await Promise.allSettled(
		[...older.values()].map((message) =>
			setButtons(message, (id) => {
				if (id === "request_middleman") {
					// A cancelled deal can be started again.
					return deal.state !== "CANCELLED";
				}
				// Staff can still read the details of earlier steps.
				return id.startsWith("mm_") && !id.startsWith("mm_info_")
					? true
					: undefined;
			}),
		),
	);
	const failed = results.find((r) => r.status === "rejected");
	if (failed) {
		throw failed.reason;
	}
}

export async function sendPanel(client: Ryneczek, deal: MiddlemanDeals) {
	const channel = await dealChannel(client, deal);
	if (!channel) {
		console.error(`Middleman #${deal.id}: channel not found.`);
		return;
	}
	const { ping, text, actions } = view(
		deal,
		client.config.admin_role,
		client.middleman.canAutomate(deal.provider),
	);
	const container = new ContainerBuilder().addTextDisplayComponents(
		new TextDisplayBuilder().setContent(text),
	);
	if (actions.length) {
		container.addActionRowComponents(buttons(deal.id, actions));
	}
	const message = await channel.send({
		components: [new TextDisplayBuilder().setContent(ping), container],
		flags: MessageFlags.IsComponentsV2,
		allowedMentions: {
			users: [deal.buyerId, deal.sellerId],
			roles: [client.config.admin_role],
		},
	});
	// Old buttons are rejected anyway, so this must not stop the deal.
	await retirePanels(client, channel, deal, message).catch((error) =>
		console.error(`Middleman #${deal.id}: old buttons not disabled:`, error),
	);
}
