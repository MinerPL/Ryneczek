import { ComponentType, Message } from "discord.js";

/**
 * Turns buttons on a sent message on or off. `isDisabled` gets the button's
 * custom ID and returns undefined for buttons that should stay as they are.
 */
export async function setButtons(
	message: Message,
	isDisabled: (customId: string) => boolean | undefined,
) {
	let changed = false;
	const components = message.components.map((c) => c.toJSON());
	for (const container of components) {
		if (container.type !== ComponentType.Container) {
			continue;
		}
		for (const row of container.components) {
			if (row.type !== ComponentType.ActionRow) {
				continue;
			}
			for (const button of row.components) {
				if (!("custom_id" in button)) {
					continue;
				}
				const disabled = isDisabled(button.custom_id);
				if (disabled !== undefined && disabled !== Boolean(button.disabled)) {
					button.disabled = disabled;
					changed = true;
				}
			}
		}
	}
	if (changed) {
		await message.edit({ components });
	}
}
