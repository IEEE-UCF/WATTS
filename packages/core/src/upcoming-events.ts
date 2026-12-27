// Upcoming events as the Discord bot lists them (/events, the weekly board). Kept apart
// from ./events so the bot doesn't pull in the website's event CRUD and Google sync.

import { and, asc, eq, gt, gte, lte, or } from 'drizzle-orm';
import type { WattsDb } from '@watts/db';
import { Events } from '@watts/db/schema';

export interface UpcomingEvent {
	id: string;
	number: number;
	title: string;
	slug: string | null;
	location: string;
	startTime: string;
	endTime: string | null;
	/** Stored Google-style: UTC midnights with an exclusive end, so read its dates in UTC. */
	allDay: boolean;
}

/**
 * Visible events (active, not hidden: the public feed) that start by `toIso` and either
 * start at or after `fromIso` or are still running then. Oldest start first.
 */
export async function listUpcomingEvents(
	db: WattsDb,
	window: { fromIso: string; toIso: string },
): Promise<UpcomingEvent[]> {
	return db
		.select({
			id: Events.id,
			number: Events.number,
			title: Events.title,
			slug: Events.slug,
			location: Events.location,
			startTime: Events.startTime,
			endTime: Events.endTime,
			allDay: Events.allDay,
		})
		.from(Events)
		.where(
			and(
				eq(Events.active, true),
				eq(Events.hidden, false),
				lte(Events.startTime, window.toIso),
				or(gte(Events.startTime, window.fromIso), gt(Events.endTime, window.fromIso)),
			),
		)
		.orderBy(asc(Events.startTime));
}
