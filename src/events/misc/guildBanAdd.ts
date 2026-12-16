import { GuildBan, Message } from "discord.js";
import Ryneczek from "#client";
import { Channel } from "#types/Config";
import { closeUserDeals } from "#utils/closeUserDeals";
import { fetchAllMessages } from "#utils/fetchAllMessages";

export async function run(client: Ryneczek, member: GuildBan) {
	// Not awaited, transcripts must not delay the message cleanup below
	closeUserDeals(client, member.user.id, "ban").catch(console.error);

	const channelsToCheck: Channel[] = client.config.channels.filter(
		(channel) => channel.clear,
	);

	for (const channel of channelsToCheck) {
		const channelMessages = await fetchAllMessages(
			client.channels.cache.get(channel.id),
		);

		const userMessages: Message[] = channelMessages.filter(
			(m: Message) => m.author.id === member.user.id,
		);

		for (const message of userMessages) {
			await message.delete().catch(() => null);
		}
	}
}
