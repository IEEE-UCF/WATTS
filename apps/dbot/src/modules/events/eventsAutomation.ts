import { EmbedBuilder, TextChannel, Message, time, TimestampStyles } from 'discord.js';
import { buildEventsEmbed, eventUrl, fetchUpcomingEvents, type UpcomingEvent } from './upcomingEvents.ts';

// The weekly board and the hour-before reminders (EVENTS_AUTOMATION_ENABLED). Both read the
// website's events from the database, the same list as /events.

interface TrackedReminder {
	eventId: string;
	messageId: string;
	eventStartTime: number;
}

export class eventsAutomation {
	client: any;
	weeklyBoardMessage: Message | null = null;
	activeReminders = new Map<string, TrackedReminder>();
	updateInterval: NodeJS.Timeout | null = null;
	reminderCheckInterval: NodeJS.Timeout | null = null;

	constructor(client: any) {
		this.client = client;
	}

	private started = false;
	/**
	 * Start the automation system
	 */
	async start() {
		// Check if automation is enabled
		if (!this.client.config.servers.main.eventsAutomation.enabled) {
			this.client.logger.log('Events automation is disabled in config.');
			return;
		}

		this.client.logger.log('Starting events automation...');
		if (this.started) return;
		this.started = true;

		// Post initial weekly board
		await this.updateWeeklyBoard();

		// Update weekly board based on config interval
		const intervalMinutes = this.client.config.servers.main.eventsAutomation.updateIntervalMinutes;
		this.updateInterval = setInterval(async () => {
			await this.updateWeeklyBoard();
		}, intervalMinutes * 60 * 1000);

		// Check for upcoming events every 5 minutes
		this.reminderCheckInterval = setInterval(async () => {
			await this.checkUpcomingEvents();
		}, 5 * 60 * 1000);

		this.client.logger.success('Events automation started.');
	}

	/**
	 * Stop the automation system
	 */
	stop() {
		if (this.updateInterval) clearInterval(this.updateInterval);
		if (this.reminderCheckInterval) clearInterval(this.reminderCheckInterval);
		if (this.started) {
			this.client.logger.log('Events automation stopped.');
		}
	}

	/**
	 * Create or update the weekly events board
	 */
	async updateWeeklyBoard() {
		try {
			const channelId = this.client.config.servers.main.channels.calendar;
			if (!channelId) {
				this.client.logger.fail('Calendar channel not configured.');
				return;
			}

			const channel = this.client.channels.cache.get(channelId) as TextChannel;
			if (!channel?.isTextBased()) {
				this.client.logger.fail('Calendar channel not found or not a text channel.');
				return;
			}

			const embed = await this.buildWeeklyEventsEmbed();

			if (this.weeklyBoardMessage) {
				// Update existing message
				await this.weeklyBoardMessage.edit({ embeds: [embed] });
			} else {
				// Post new message
				this.weeklyBoardMessage = await channel.send({ embeds: [embed] });
			}

			if (this.client.config.debug) {
				this.client.logger.log('Weekly events board updated.');
			}
		} catch (error) {
			this.client.logger.fail(`Error updating weekly board: ${error}`);
		}
	}

	/**
	 * Build the weekly events embed (the same embed as /events)
	 */
	async buildWeeklyEventsEmbed(): Promise<EmbedBuilder> {
		const events = await fetchUpcomingEvents(this.client);

		if (events.length === 0) {
			return this.client.createEmbed()
				.setTitle('📅  Events This Week')
				.setDescription('No events scheduled for this week.')
				.setTimestamp()
				.setFooter({ text: `Last updated • ${this.client.config.embed.footer}` });
		}

		return buildEventsEmbed(this.client, events).setFooter({ text: `${this.client.config.embed.footer}` });
	}

	/**
	 * Check for events starting soon and manage reminders
	 */
	async checkUpcomingEvents() {
		if (!this.client.config.servers.main.eventReminders.enabled) {
			return;
		}

		try {
			const now = Date.now();
			const reminderMinutes = this.client.config.servers.main.eventReminders.reminderMinutes;
			const reminderTime = reminderMinutes * 60 * 1000; // Convert to milliseconds

			// Once an event has started, its reminder has done its job: delete it.
			for (const [eventId, reminder] of this.activeReminders) {
				if (reminder.eventStartTime <= now) await this.deleteReminder(eventId);
			}

			const events = await fetchUpcomingEvents(this.client, reminderTime);
			for (const event of events) {
				// All-day events (stored as UTC midnights) have no start time worth a reminder.
				if (event.allDay) continue;
				const eventStart = Date.parse(event.startTime);
				const timeDiff = eventStart - now;

				// One reminder per event occurrence; a moved event gets a new one.
				const eventId = `${event.id}_${eventStart}`;

				// Check if event is within reminder window, +/- 10 minutes
				const isInReminderWindow = timeDiff <= reminderTime && timeDiff > reminderTime - (5 * 60 * 1000);
				if (isInReminderWindow && !this.activeReminders.has(eventId)) {
					await this.sendReminder(event, eventId);
				}
			}
		} catch (error) {
			this.client.logger.fail(`Error checking upcoming events: ${error}`);
		}
	}

	/**
	 * Send a reminder for an upcoming event
	 */
	async sendReminder(event: UpcomingEvent, eventId: string) {
		try {
			const channelId = this.client.config.servers.main.channels.reminders;
			if (!channelId) return;

			const channel = this.client.channels.cache.get(channelId) as TextChannel;
			if (!channel?.isTextBased()) return;

			const reminderHours = this.client.config.servers.main.eventReminders.reminderMinutes / 60;
			// TODO(bug, deferred): `roleToPing` isn't a real Config field — the actual field is
			// `reminderRole` (config.ts, backed by ROLE_REMINDER_ID). This always reads undefined,
			// so the reminder role is never pinged below. Needs another look before relying on it.
			const roleToPing = this.client.config.servers.main.roleToPing;

			const embed = this.client.createEmbed()
				.setTitle(`⏰  Event Starting in ${reminderHours} hour!`)
				.setURL(eventUrl(this.client, event))
				.setDescription(`**${event.title.trim() ? event.title : 'Untitled Event'}** is starting soon!`)
				.addFields(
					{ name: '📅  Start Time', value: time(new Date(event.startTime), TimestampStyles.LongDateTime), inline: true },
					{ name: '📍 Location', value: event.location.trim() ? event.location.trim() : 'Check Announcement', inline: true },
				)
				.setColor('#FF6B6B'); // Red/orange for urgency - not IEEE hex code? lmao

			const content = roleToPing ? `<@&${roleToPing}>` : '';
			const message = await channel.send({ content, embeds: [embed] });

			// Track this reminder
			this.activeReminders.set(eventId, {
				eventId,
				messageId: message.id,
				eventStartTime: Date.parse(event.startTime),
			});

			this.client.logger.success(`Sent reminder for: ${event.title}`);
		} catch (error) {
			this.client.logger.fail(`Error sending reminder: ${error}`);
		}
	}

	/**
	 * Delete a reminder message
	 */
	async deleteReminder(eventId: string) {
		try {
			const reminder = this.activeReminders.get(eventId);
			if (!reminder) return;

			const channelId = this.client.config.servers.main.channels.reminders;
			if (!channelId) return;

			const channel = this.client.channels.cache.get(channelId) as TextChannel;
			if (!channel?.isTextBased()) return;

			const message = await channel.messages.fetch(reminder.messageId).catch(() => null);
			if (message) {
				await message.delete();
				this.client.logger.log(`Deleted reminder for event: ${eventId}`);
			}

			this.activeReminders.delete(eventId);
		} catch (error) {
			this.client.logger.fail(`Error deleting reminder: ${error}`);
		}
	}

	async cleanupOnShutdown() {
		try {
			// Delete weekly board
			if (this.weeklyBoardMessage) {
				await this.weeklyBoardMessage.delete().catch(() => null);
				this.client.logger.log('Deleted weekly board message on shutdown.');
			}

			// Delete all active reminders
			for (const [eventId, reminder] of this.activeReminders.entries()) {
				const channelId = this.client.config.servers.main.channels.reminders;
				const channel = this.client.channels.cache.get(channelId) as TextChannel;

				if (channel?.isTextBased()) {
					const msg = await channel.messages.fetch(reminder.messageId).catch(() => null);
					if (msg) await msg.delete().catch(() => null);
				}

				this.activeReminders.delete(eventId);
			}

			this.client.logger.log('Cleaned up reminders on shutdown.');
		} catch (err) {
			this.client.logger.fail(`Error during shutdown cleanup: ${err}`);
		}
	}

}