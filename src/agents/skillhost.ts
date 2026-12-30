import type { ParsedMail } from "mailparser";
import { TransferData } from "#types/Agents";

export default class SkillHost {
	static parseTransferMail = async (
		mail: ParsedMail,
	): Promise<TransferData | undefined> => {
		const content = mail.text;
		if (!content) {
			throw new Error("Received new SkillHost mail with no content");
		}
		// Amounts look like "5,00" or "1 250,07".
		const amount = content.match(
			/^Kwota:\s*(\d{1,3}(?:\s\d{3})+|\d+)(?:,(\d{2}))?\s*wPLN\s*$/m,
		);
		const account = content.match(/^Odbiorca \(ID\):\s*(\d+)\s*$/m)?.[1];
		// The HTML buttons use tracking links, so the direct one is taken from the text.
		const acceptUrl = content.match(
			/https:\/\/panel\.skillhost\.pl\/panel\/konto\/potwierdz_transfer\/[\w-]+\/?/,
		)?.[0];
		if (!amount || !account || !acceptUrl) {
			throw new Error(
				"Failed to parse SkillHost transfer data from notification",
			);
		}
		return {
			provider: "skillhost",
			account,
			amount: Number(`${amount[1].replace(/\s/g, "")}.${amount[2] ?? "00"}`),
			acceptUrl,
		};
	};
}
