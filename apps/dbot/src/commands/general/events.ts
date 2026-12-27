import { SlashCommandBuilder, ChatInputCommandInteraction } from 'discord.js';
import { Command } from '../../structs/Command.ts';
import { PermissionLevel } from '../../modules/helpers/Utils.ts';
import { buildEventsEmbed, fetchUpcomingEvents } from '../../modules/events/upcomingEvents.ts';

export class EventsCommand extends Command {
	constructor(client: any) {
		super(client, {
			name: 'events',
			description: 'Lists all the upcoming club events.',
			usage: 'events',
			category: 'general',
			permissionLevel: PermissionLevel.GUEST,
			guildOnly: false,
			cooldown: 5,
		});
	}
	async run(interaction: ChatInputCommandInteraction): Promise<void> {
		await interaction.deferReply();

		try {
			// The website's events (the same list as its public feed) for the next 7 days.
			const events = await fetchUpcomingEvents(this.client);

			if (events.length === 0) {
				await interaction.editReply('There are no events scheduled in the next week.');
				return;
			}

			const embed = buildEventsEmbed(this.client, events).setFooter({
				text: `${events.length} event${events.length !== 1 ? 's' : ''} in the next 7 days`,
			});
			await interaction.editReply({ embeds: [embed] });
		} catch (error) {
			this.client.logger.fail(`Error fetching events: ${error}`);
			await interaction.editReply('An error occurred while fetching events. Please try again later.');
		}
	}

	command(): SlashCommandBuilder {
		return new SlashCommandBuilder()
			.setName(this.name)
			.setDescription(this.description);
	}
}
