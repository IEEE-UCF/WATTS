// Upcoming events for /events and the weekly board, read from the website's database —
// the same events the site's public feed shows (active, not hidden). Each one links to its
// public event page.

import { EmbedBuilder, time, TimestampStyles } from 'discord.js';
import { eventPath } from '@watts/core/event-path';
import { listUpcomingEvents, type UpcomingEvent } from '@watts/core/upcoming-events';

export type { UpcomingEvent };

export const DAY_MS = 86_400_000;
export const WEEK_MS = 7 * DAY_MS;
/** Discord allows at most 25 fields in one embed. */
const MAX_FIELDS = 25;
/** The club's zone, for deciding which all-day events are still "today". */
const CLUB_ZONE = 'America/New_York';

/** yyyy-mm-dd of `ms` in `timeZone`; these strings compare in date order. */
function dayStamp(ms: number, timeZone: string): string {
	return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
}

/** An all-day event's last day (its stored end is the exclusive midnight after it). */
function allDayLastMs(e: UpcomingEvent): number {
	const start = Date.parse(e.startTime);
	return e.endTime ? Math.max(start, Date.parse(e.endTime) - DAY_MS) : start;
}

/** Hasn't finished yet. An all-day event lasts through its last day, in the club's zone. */
export function stillOn(e: UpcomingEvent, now: number): boolean {
	if (e.allDay) return dayStamp(allDayLastMs(e), 'UTC') >= dayStamp(now, CLUB_ZONE);
	const end = e.endTime ? Date.parse(e.endTime) : Date.parse(e.startTime);
	return end > now || Date.parse(e.startTime) >= now;
}

/** Events that haven't finished and start within the next `withinMs`, soonest first. */
export async function fetchUpcomingEvents(client: any, withinMs: number = WEEK_MS): Promise<UpcomingEvent[]> {
	const now = Date.now();
	const events = await listUpcomingEvents(client.database.getDB(), {
		// A day back, so all-day events (stored as UTC midnights) that are still today come back too.
		fromIso: new Date(now - DAY_MS).toISOString(),
		toIso: new Date(now + withinMs).toISOString(),
	});
	return events.filter((e) => stillOn(e, now));
}

export function eventUrl(client: any, e: UpcomingEvent): string {
	return `${String(client.config.siteUrl).replace(/\/$/, '')}${eventPath(e)}`;
}

function durationString(seconds: number): string {
	const days = Math.floor(seconds / 86400);
	const hrs = Math.floor((seconds % 86400) / 3600);
	const mins = Math.floor((seconds % 3600) / 60);
	let result = '';
	if (days > 0) result += `${days}d `;
	if (hrs > 0) result += `${hrs}h `;
	if (mins > 0) result += `${mins}m`;
	return result.trim() || '<1m';
}

const utcDay = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });

function fieldValue(client: any, e: UpcomingEvent, now: number): string {
	const lines: string[] = [];
	const start = new Date(e.startTime);
	if (e.allDay) {
		// Dates in UTC: reading a UTC midnight in Eastern lands on the evening before.
		const last = allDayLastMs(e);
		lines.push(`🗓️ ${last > start.getTime() ? `${utcDay.format(start)} – ${utcDay.format(last)}` : utcDay.format(start)} · all day`);
	} else {
		const when = start.getTime() <= now ? 'happening now' : time(start, TimestampStyles.RelativeTime);
		lines.push(`${time(start, TimestampStyles.ShortDateTime)} (${when})`);
	}
	lines.push(e.location.trim() ? `📍 ${e.location.trim()}` : '📍 TBA/Check Announcement');
	if (!e.allDay && e.endTime) {
		const seconds = Math.floor((Date.parse(e.endTime) - start.getTime()) / 1000);
		if (seconds > 0) lines.push(`⏱️ ${durationString(seconds)}`);
	}
	lines.push(`🔗 [Event page](${eventUrl(client, e)})`);
	return lines.join('\n');
}

/**
 * "Events This Week" with one field per event, at most 25 (Discord's limit). When there
 * are more, the description says so and links the full list on the website.
 */
export function buildEventsEmbed(client: any, events: UpcomingEvent[], now: number = Date.now()): EmbedBuilder {
	const shown = events.slice(0, MAX_FIELDS);
	const embed = new EmbedBuilder()
		.setTitle('📅  Events This Week')
		.setColor(client.config.embed.color)
		.setTimestamp();
	if (events.length > shown.length) {
		const site = String(client.config.siteUrl).replace(/\/$/, '');
		embed.setDescription(`Showing the first ${shown.length} of ${events.length}. All events: ${site}/events`);
	}
	for (const e of shown) {
		embed.addFields({ name: e.title.trim() ? e.title.slice(0, 256) : 'Untitled Event', value: fieldValue(client, e, now), inline: false });
	}
	return embed;
}
