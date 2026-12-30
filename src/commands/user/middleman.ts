import {
	ChatInputCommandInteraction,
	ContainerBuilder,
	MessageFlags,
	SlashCommandBuilder,
	TextDisplayBuilder,
} from "discord.js";
import Ryneczek from "#client";

export const data = {
	...new SlashCommandBuilder()
		.setName("middleman")
		.setDescription("Jak działa middleman?")
		.setContexts(0)
		.toJSON(),
};

export async function run(
	_client: Ryneczek,
	interaction: ChatInputCommandInteraction,
) {
	await interaction.reply({
		components: [
			new ContainerBuilder().addTextDisplayComponents(
				new TextDisplayBuilder().setContent(
					`## Jak działa zakup z middlemanem\n\n1. Na kanale zakupu kliknij „Poproś o middlemana”.\n2. Obie strony akceptują te same warunki.\n3. Sprzedający wysyła wPLN na konto pośrednika podane __na kanale zakupu__.\n4. Po sprawdzeniu wpłaty kupujący płaci __bezpośrednio sprzedającemu__.\n5. Sprzedający potwierdza otrzymanie pieniędzy.\n6. wPLN trafiają na konto kupującego.\n\nW razie problemu środki są zamrażane, a sprawę rozstrzyga administracja.\n\n**Nigdy nie wysyłaj środków na konto podane w wiadomości prywatnej!**\n\n**Administrator** pośredniczy za darmo, ale trzeba na niego poczekać. **Automatyczny** middleman (tylko psHost i SkillHost) działa szybciej i może doliczyć sprzedającemu do 0.15 wPLN na utrzymanie systemu i rozpoznanie wpłaty. Dokładną opłatę widać przed akceptacją.`,
				),
			),
		],
		flags: MessageFlags.IsComponentsV2,
	});
}
