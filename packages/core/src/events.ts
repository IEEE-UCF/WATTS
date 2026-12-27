import { and, asc, count, eq, gte, inArray, lt } from 'drizzle-orm';
import type { WattsDb } from '@watts/db';
import {
	Events,
	EventAttendees,
	EventLabels,
	EventSeries,
	EventPhotos,
	Members,
	RoomReservations,
	type EventNotificationSettings,
} from '@watts/db/schema';
import { DomainError } from './errors';
import { recordRedirect } from './redirects';
import { slugify } from './slugs';

export interface CreateEventInput {
	title: string;
	description: string;
	location: string;
	/** ISO string; normalised to UTC ISO on write. */
	startTime: string;
	endTime?: string;
	committeeId?: string;
	flyerUrl?: string;
	rsvpLink?: string;
	requiresDues?: boolean;
	/** FK → event_labels.id. Drives the Google Calendar colour. */
	labelId?: string | null;
	/** Also publish a Discord scheduled event (picked up by the bot reconciler). */
	isGlobal?: boolean;
	/** Keep in the system + Google Calendar but exclude from the public/dashboard feed. */
	hidden?: boolean;
	/** IANA tz, e.g. "America/New_York". Defaults to Eastern. */
	timeZone?: string;
	allDay?: boolean;
	/** 'none' (or omitted) means no reservation is tracked; any other value creates/keeps a RoomReservations row. */
	roomReservationStatus?: 'none' | 'unsubmitted' | 'pending' | 'confirmed' | 'rejected';
	roomReservationRoom?: string;
	roomReservationNumber?: string;
	/** Whether the creator wants to be pinged via Discord when this event updates */
	pingCreatorOnUpdate?: boolean;
	/** Discord reminder settings (see ./event-notifications); unset keys use defaults. */
	notificationSettings?: EventNotificationSettings;
	/**
	 * Google-style recurrence lines (["RRULE:FREQ=WEEKLY;BYDAY=TU"]) — makes this the
	 * first occurrence of a repeating series. On update, null = stop repeating.
	 */
	recurrence?: string[] | null;
}

export type UpdateEventInput = Partial<CreateEventInput>;

/** Google's three choices when editing / deleting one occurrence of a repeating event. */
export type SeriesScope = 'this' | 'following' | 'all';

/**
 * Every visible active event, oldest start first — the public/dashboard feed.
 * Excludes `hidden` events (holidays, breaks, anything staff flagged out).
 * Left-joined with its room reservation (if any) — same shape as listAllEvents,
 * so both feed the same API `toDisplay`/`withLabels` pipeline.
 */
export async function listActiveEvents(db: WattsDb) {
	const rows = await db
		.select({ event: Events, roomReservation: RoomReservations })
		.from(Events)
		.leftJoin(RoomReservations, eq(RoomReservations.eventId, Events.id))
		.where(and(eq(Events.active, true), eq(Events.hidden, false)))
		.orderBy(asc(Events.startTime));
	return rows.map(({ event, roomReservation }) => ({ ...event, roomReservation }));
}

/**
 * Feed view of repeating events: every past occurrence, but only the next upcoming
 * one per series, so a weekly meeting doesn't fill a list with a year of copies.
 * Expects rows sorted by start time (as listActiveEvents returns them).
 */
export function nextOccurrenceOnly<
	T extends { seriesId: string | null; startTime: string; endTime: string | null },
>(rows: T[], now = Date.now()): T[] {
	const seen = new Set<string>();
	return rows.filter((r) => {
		if (!r.seriesId) return true;
		if (new Date(r.endTime ?? r.startTime).getTime() < now) return true;
		if (seen.has(r.seriesId)) return false;
		seen.add(r.seriesId);
		return true;
	});
}

/** Every event including inactive/soft-deleted — for the staff management grid.
 * Left-joined with its room reservation (if any) so the admin edit form can show
 * the real reservation status instead of guessing. */
export async function listAllEvents(db: WattsDb) {
	const rows = await db
		.select({ event: Events, roomReservation: RoomReservations })
		.from(Events)
		.leftJoin(RoomReservations, eq(RoomReservations.eventId, Events.id))
		.orderBy(asc(Events.startTime));
	return rows.map(({ event, roomReservation }) => ({ ...event, roomReservation }));
}

export interface EventActivity {
	attendeeCount: number;
	photoCount: number;
	publicPhotoCount: number;
}

/**
 * Per-event check-in and photo counts for the admin event list's post-event checklist.
 * Two grouped counts over indexed event_id columns; events with neither are absent.
 */
export async function getEventActivity(db: WattsDb): Promise<Map<string, EventActivity>> {
	const [attendees, photos] = await Promise.all([
		db
			.select({ eventId: EventAttendees.eventId, n: count() })
			.from(EventAttendees)
			.groupBy(EventAttendees.eventId),
		db
			.select({ eventId: EventPhotos.eventId, visibility: EventPhotos.visibility, n: count() })
			.from(EventPhotos)
			.groupBy(EventPhotos.eventId, EventPhotos.visibility),
	]);

	const byEvent = new Map<string, EventActivity>();
	const entry = (id: string) => {
		let e = byEvent.get(id);
		if (!e) {
			e = { attendeeCount: 0, photoCount: 0, publicPhotoCount: 0 };
			byEvent.set(id, e);
		}
		return e;
	};
	for (const row of attendees) entry(row.eventId).attendeeCount = row.n;
	for (const row of photos) {
		const e = entry(row.eventId);
		e.photoCount += row.n;
		if (row.visibility === 'public') e.publicPhotoCount += row.n;
	}
	return byEvent;
}

/**
 * How many members checked into each event today, for the Staff Hub's Event Ops panel.
 * "Today" is a UTC day boundary — close enough for a staff convenience count, not worth
 * pulling in a timezone library here for the few hours of skew around midnight Eastern.
 */
export async function getTodaysCheckIns(db: WattsDb) {
	const todayStart = new Date();
	todayStart.setUTCHours(0, 0, 0, 0);

	const rows = await db
		.select({ eventId: Events.id, eventTitle: Events.title, timestamp: EventAttendees.timestamp })
		.from(EventAttendees)
		.innerJoin(Events, eq(Events.id, EventAttendees.eventId))
		.where(gte(EventAttendees.timestamp, todayStart));

	const byEvent = new Map<string, { eventId: string; eventTitle: string; count: number }>();
	for (const row of rows) {
		const existing = byEvent.get(row.eventId);
		if (existing) existing.count += 1;
		else byEvent.set(row.eventId, { eventId: row.eventId, eventTitle: row.eventTitle, count: 1 });
	}
	return [...byEvent.values()];
}

/**
 * Who checked into one event, for the admin post-event summary. A "first-timer" is someone
 * with no check-in at any event that started before this one.
 */
export async function getEventAttendees(db: WattsDb, eventId: string) {
	const [event] = await db
		.select({ id: Events.id, title: Events.title, startTime: Events.startTime })
		.from(Events)
		.where(eq(Events.id, eventId))
		.limit(1);
	if (!event) throw new DomainError('NOT_FOUND', 'Event not found');

	const rows = await db
		.select({
			memberId: Members.id,
			firstName: Members.firstName,
			lastName: Members.lastName,
			ucfEmail: Members.ucfEmail,
			major: Members.major,
			graduationYear: Members.graduationYear,
			duesPaid: Members.duesPaid,
			checkedInAt: EventAttendees.timestamp,
		})
		.from(EventAttendees)
		.innerJoin(Members, eq(Members.id, EventAttendees.memberId))
		.where(eq(EventAttendees.eventId, eventId))
		.orderBy(asc(EventAttendees.timestamp));

	const returning = new Set<string>();
	if (rows.length > 0) {
		const earlier = await db
			.selectDistinct({ memberId: EventAttendees.memberId })
			.from(EventAttendees)
			.innerJoin(Events, eq(Events.id, EventAttendees.eventId))
			.where(
				and(
					inArray(
						EventAttendees.memberId,
						rows.map((r) => r.memberId),
					),
					lt(Events.startTime, event.startTime),
				),
			);
		for (const r of earlier) returning.add(r.memberId);
	}

	const attendees = rows.map((r) => ({ ...r, firstTime: !returning.has(r.memberId) }));
	return {
		event,
		attendees,
		stats: {
			total: attendees.length,
			duesPaid: attendees.filter((a) => a.duesPaid).length,
			firstTimers: attendees.filter((a) => a.firstTime).length,
		},
	};
}

/**
 * Upcoming, active events whose room reservation isn't confirmed yet — the web-side read of
 * the same alert the bot's discordEventSync.ts already posts to Discord.
 * `isNewSinceAnnounced` mirrors that reconciler's own comparison (status !== lastAnnouncedStatus)
 * so staff can tell "still waiting" apart from "changed since anyone last saw it."
 */
export async function getRoomReservationAlerts(db: WattsDb) {
	const events = await listActiveEvents(db);
	const now = Date.now();
	return events
		.filter((e) => new Date(e.startTime).getTime() >= now)
		.filter((e) => e.roomReservation && e.roomReservation.status !== 'confirmed')
		.map((e) => ({
			eventId: e.id,
			eventTitle: e.title,
			startTime: e.startTime,
			status: e.roomReservation!.status,
			isNewSinceAnnounced: e.roomReservation!.status !== e.roomReservation!.lastAnnouncedStatus,
		}));
}

export async function getEventById(db: WattsDb, id: string) {
	const [row] = await db
		.select({ event: Events, roomReservation: RoomReservations })
		.from(Events)
		.leftJoin(RoomReservations, eq(RoomReservations.eventId, Events.id))
		.where(eq(Events.id, id))
		.limit(1);
	if (!row) throw new DomainError('NOT_FOUND', 'Event not found');
	return { ...row.event, roomReservation: row.roomReservation };
}

export async function getEventBySlug(db: WattsDb, slug: string) {
	const [row] = await db
		.select({ event: Events, roomReservation: RoomReservations })
		.from(Events)
		.leftJoin(RoomReservations, eq(RoomReservations.eventId, Events.id))
		.where(eq(Events.slug, slug))
		.limit(1);
	if (!row) throw new DomainError('NOT_FOUND', 'Event not found');
	return { ...row.event, roomReservation: row.roomReservation };
}

/**
 * The readable part of an event's URL, /events/[number]/[slug]: "GBM #3: Industry
 * Night" → "gbm-3-industry-night". It needn't be unique (the number is), and it follows
 * the title, so it's never edited by hand.
 */
export function eventSlug(title: string): string {
	return slugify(title, 56, 'event');
}

export async function createEvent(
	db: WattsDb,
	input: CreateEventInput,
	opts: { createdByUserId?: string | null } = {},
) {
	// Refuse a bad repeat rule before anything is written.
	if (input.recurrence?.length) (await import('./event-series')).validateRecurrence(input.recurrence);
	const [inserted] = await db
		.insert(Events)
		.values({
			title: input.title,
			description: input.description,
			location: input.location,
			startTime: new Date(input.startTime).toISOString(),
			endTime: input.endTime ? new Date(input.endTime).toISOString() : null,
			committeeId: input.committeeId ?? null,
			flyerUrl: input.flyerUrl ?? null,
			rsvpLink: input.rsvpLink ?? null,
			slug: eventSlug(input.title),
			requiresDues: input.requiresDues ?? false,
			labelId: input.labelId ?? null,
			isGlobal: input.isGlobal ?? false,
			hidden: input.hidden ?? false,
			timeZone: input.timeZone ?? 'America/New_York',
			allDay: input.allDay ?? false,
			createdByUserId: opts.createdByUserId ?? null,
			pingCreatorOnUpdate: input.pingCreatorOnUpdate ?? false,
			notificationSettings: input.notificationSettings ?? {},
		})
		.returning();
	const event = inserted!;

	if (input.roomReservationStatus && input.roomReservationStatus !== 'none') {
		await db.insert(RoomReservations).values({
			eventId: event.id,
			status: input.roomReservationStatus,
			room: input.roomReservationRoom ?? null,
			reservationNumber: input.roomReservationNumber ?? null,
			isManualOverride: true,
			// Seeded null (not equal to `status`) so the bot's next reconcile poll sees a
			// real diff and posts the initial "needs a room reservation" announcement.
			lastAnnouncedStatus: null,
			lastAnnouncedRoom: null,
		});
	}

	if (input.recurrence?.length) {
		const { startSeriesFromEvent } = await import('./event-series');
		await startSeriesFromEvent(db, event.id, input.recurrence);
	}

	const synced = await syncEventToGoogle(db, event.id);
	return { event: synced ?? event };
}

/**
 * Edit an event. For one occurrence of a repeating event, `scope` picks Google's
 * "This event" (default) / "This and following events" / "All events".
 * Setting `recurrence` on a one-off event turns it into a series starting here.
 */
export async function updateEvent(
	db: WattsDb,
	id: string,
	data: UpdateEventInput,
	opts: { scope?: SeriesScope } = {},
) {
	const [current] = await db.select().from(Events).where(eq(Events.id, id)).limit(1);
	if (!current) throw new DomainError('NOT_FOUND', 'Event not found');

	if (current.seriesId) {
		const { updateSeriesOccurrence } = await import('./event-series');
		return updateSeriesOccurrence(db, current, data, opts.scope ?? 'this');
	}

	if (data.recurrence?.length) (await import('./event-series')).validateRecurrence(data.recurrence);
	const event = await applyEventPatch(db, id, data);
	if (data.recurrence?.length) {
		const { startSeriesFromEvent } = await import('./event-series');
		await startSeriesFromEvent(db, id, data.recurrence);
	}
	const synced = await syncEventToGoogle(db, event.id);
	return { event: synced ?? event };
}

/**
 * Write an edit to one event row (+ its room reservation) without touching Google.
 * Shared by single events and by series edits. `recurrence` is ignored here.
 */
export async function applyEventPatch(db: WattsDb, id: string, data: UpdateEventInput) {
	const patch: Record<string, unknown> = { updatedAt: new Date().toISOString() };
	if (data.title !== undefined) {
		patch.title = data.title;
		// The URL's readable part follows the title. /events/[number]/old-name still
		// works (the number decides), and the old name is kept for the older
		// /events/[slug] links shared before numbered URLs.
		const [current] = await db
			.select({ slug: Events.slug })
			.from(Events)
			.where(eq(Events.id, id))
			.limit(1);
		const next = eventSlug(data.title);
		if (current && current.slug !== next) {
			patch.slug = next;
			await recordRedirect(db, 'event', current.slug, id);
		}
	}
	if (data.description !== undefined) patch.description = data.description;
	if (data.location !== undefined) patch.location = data.location;
	if (data.startTime !== undefined) patch.startTime = new Date(data.startTime).toISOString();
	if (data.endTime !== undefined) patch.endTime = data.endTime ? new Date(data.endTime).toISOString() : null;
	if (data.committeeId !== undefined) patch.committeeId = data.committeeId ?? null;
	if (data.flyerUrl !== undefined) patch.flyerUrl = data.flyerUrl ?? null;
	if (data.rsvpLink !== undefined) patch.rsvpLink = data.rsvpLink ?? null;
	if (data.requiresDues !== undefined) patch.requiresDues = data.requiresDues;
	if (data.labelId !== undefined) patch.labelId = data.labelId ?? null;
	if (data.isGlobal !== undefined) patch.isGlobal = data.isGlobal;
	if (data.hidden !== undefined) patch.hidden = data.hidden;
	if (data.timeZone !== undefined) patch.timeZone = data.timeZone;
	if (data.allDay !== undefined) patch.allDay = data.allDay;
	if (data.pingCreatorOnUpdate !== undefined) patch.pingCreatorOnUpdate = data.pingCreatorOnUpdate;
	if (data.notificationSettings !== undefined) patch.notificationSettings = data.notificationSettings;

	const [event] = await db.update(Events).set(patch).where(eq(Events.id, id)).returning();
	if (!event) throw new DomainError('NOT_FOUND', 'Event not found');

	if (data.roomReservationStatus !== undefined) {
		const existing = await db
			.select()
			.from(RoomReservations)
			.where(eq(RoomReservations.eventId, id))
			.limit(1);

		if (data.roomReservationStatus === 'none') {
			if (existing.length > 0) {
				await db.delete(RoomReservations).where(eq(RoomReservations.eventId, id));
			}
		} else if (existing.length > 0) {
			// Leave lastAnnouncedStatus/lastAnnouncedRoom untouched — only the bot writes
			// those, after it announces. A real status/room change here still produces a
			// diff for reconcileReservations() to pick up and announce.
			await db
				.update(RoomReservations)
				.set({
					status: data.roomReservationStatus,
					room: data.roomReservationRoom ?? existing[0]!.room,
					reservationNumber: data.roomReservationNumber ?? existing[0]!.reservationNumber,
					isManualOverride: true,
					updatedAt: new Date().toISOString(),
				})
				.where(eq(RoomReservations.eventId, id));
		} else {
			await db.insert(RoomReservations).values({
				eventId: id,
				status: data.roomReservationStatus,
				room: data.roomReservationRoom ?? null,
				reservationNumber: data.roomReservationNumber ?? null,
				isManualOverride: true,
				lastAnnouncedStatus: null,
				lastAnnouncedRoom: null,
			});
		}
	}

	return event;
}

/**
 * Soft delete: the website is the source of truth, so a "delete" deactivates the
 * row (keeps it for audit + attendee history) and removes the Google Calendar
 * mirror. The Discord scheduled event is cleaned up by the bot reconciler once
 * the row is no longer active + global.
 */
export async function deleteEvent(db: WattsDb, id: string, opts: { scope?: SeriesScope } = {}) {
	const [event] = await db.select().from(Events).where(eq(Events.id, id)).limit(1);
	if (!event) throw new DomainError('NOT_FOUND', 'Event not found');

	if (event.seriesId) {
		const { deleteSeriesOccurrence } = await import('./event-series');
		return deleteSeriesOccurrence(db, event, opts.scope ?? 'this');
	}

	if (event.googleCalendarEventId) {
		try {
			const { createCalendarClient } = await import('@watts/calendar');
			await createCalendarClient().deleteEvent(event.googleCalendarEventId);
		} catch (err) {
			console.error('[deleteEvent] Google Calendar cleanup failed for', id, err);
		}
	}

	await db
		.update(Events)
		.set({
			active: false,
			googleCalendarEventId: null,
			syncStatus: 'synced',
			lastSyncedAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
		})
		.where(eq(Events.id, id));
}

/**
 * Undo a soft delete: reactivate the event and re-publish it to Google Calendar
 * (a fresh mirror, since archiving cleared `googleCalendarEventId`). No-op if it
 * is already active.
 */
export async function restoreEvent(db: WattsDb, id: string) {
	const [event] = await db.select().from(Events).where(eq(Events.id, id)).limit(1);
	if (!event) throw new DomainError('NOT_FOUND', 'Event not found');
	if (event.active) return { event };

	if (event.seriesId) {
		const { restoreSeriesOccurrence } = await import('./event-series');
		return restoreSeriesOccurrence(db, event);
	}

	await db
		.update(Events)
		.set({ active: true, updatedAt: new Date().toISOString() })
		.where(eq(Events.id, id));

	const synced = await syncEventToGoogle(db, id);
	return { event: synced ?? event };
}

/**
 * Permanently remove an event (and its attendee rows, via FK cascade) and its
 * Google Calendar mirror. For real cleanup — soft delete via `deleteEvent` is the
 * normal path. Best-effort on the Google side: a failure there is logged, not
 * fatal.
 */
export async function hardDeleteEvent(db: WattsDb, id: string) {
	const [event] = await db.select().from(Events).where(eq(Events.id, id)).limit(1);
	if (!event) throw new DomainError('NOT_FOUND', 'Event not found');

	if (event.seriesId) {
		const { hardDeleteSeriesOccurrence } = await import('./event-series');
		return hardDeleteSeriesOccurrence(db, event);
	}

	if (event.googleCalendarEventId) {
		try {
			const { createCalendarClient } = await import('@watts/calendar');
			await createCalendarClient().deleteEvent(event.googleCalendarEventId);
		} catch (err) {
			console.error('[hardDeleteEvent] Google Calendar cleanup failed for', id, err);
		}
	}

	await db.delete(Events).where(eq(Events.id, id));
}

/**
 * Push one event to Google Calendar (create or update) and record the outcome on
 * the row. Never throws for a sync failure — it sets `syncStatus = 'error'` and
 * returns the row so staff can hit "Re-sync". Reused by the `event.resync`
 * mutation. Returns the (possibly updated) event row, or null if it vanished.
 */
export async function syncEventToGoogle(db: WattsDb, id: string) {
	const [event] = await db.select().from(Events).where(eq(Events.id, id)).limit(1);
	if (!event) return null;

	// An occurrence of a repeating event syncs through its series' recurring master.
	if (event.seriesId) {
		const { syncOccurrenceToGoogle } = await import('./event-series');
		return syncOccurrenceToGoogle(db, event);
	}

	try {
		const { createCalendarClient } = await import('@watts/calendar');
		const client = createCalendarClient();
		const payload = await googlePayloadFor(db, event);

		const result = event.googleCalendarEventId
			? await client.updateEvent(event.googleCalendarEventId, payload)
			: await client.createEvent(payload);

		const [updated] = await db
			.update(Events)
			.set({
				googleCalendarEventId: result.googleCalendarEventId ?? event.googleCalendarEventId ?? null,
				syncStatus: result.status === 'skipped' ? 'skipped' : 'synced',
				lastSyncedAt: new Date().toISOString(),
				updatedAt: new Date().toISOString(),
			})
			.where(eq(Events.id, id))
			.returning();
		return updated ?? event;
	} catch (err) {
		console.error('[syncEventToGoogle] failed for', id, err);
		const [updated] = await db
			.update(Events)
			.set({ syncStatus: 'error', updatedAt: new Date().toISOString() })
			.where(eq(Events.id, id))
			.returning();
		return updated ?? event;
	}
}

/**
 * The Google Calendar body for one event row: "[Category] Title", its category colour /
 * native label, and its own times. Series masters reuse it with the series' times.
 */
export async function googlePayloadFor(
	db: WattsDb,
	event: typeof Events.$inferSelect,
): Promise<import('@watts/calendar').CalendarEventInput> {
	let label:
		| { name: string; slug: string; colorId: string | null; googleLabelId: string | null }
		| null = null;
	if (event.labelId) {
		const [row] = await db
			.select({
				name: EventLabels.name,
				slug: EventLabels.slug,
				colorId: EventLabels.colorId,
				googleLabelId: EventLabels.googleLabelId,
			})
			.from(EventLabels)
			.where(eq(EventLabels.id, event.labelId))
			.limit(1);
		label = row ?? null;
	}
	const { withCategoryPrefix } = await import('@watts/calendar');
	return {
		// "[Social] Board Game Night" on Google; our stored title stays as typed.
		summary: withCategoryPrefix(event.title, label?.name),
		description: event.description,
		location: event.location,
		start: event.startTime,
		end: event.endTime,
		timeZone: event.timeZone,
		allDay: event.allDay,
		colorId: label?.colorId ?? null,
		googleLabelId: label?.googleLabelId ?? null,
		wattsEventId: event.id,
		wattsLabel: label?.slug ?? null,
	};
}

// ─────────────────────────── import from Google ───────────────────────────

export interface ImportFromGoogleOptions {
	/** Only consider Google events starting at/after this ISO. Default: start of today. */
	sinceIso?: string;
	/** Refresh already-linked rows when Google's copy is newer. Default false. */
	updateExisting?: boolean;
	/** Report only — write nothing. Default false. */
	dryRun?: boolean;
	/** Stamped onto newly imported rows for audit. */
	importedByUserId?: string | null;
}

export interface ImportedEventSummary {
	googleCalendarEventId: string;
	title: string;
	start: string | null;
	action: 'imported' | 'updated' | 'skipped';
	reason?: string;
}

function startOfTodayIso(): string {
	const d = new Date();
	d.setHours(0, 0, 0, 0);
	return d.toISOString();
}

function googleStart(g: import('@watts/calendar').GoogleEvent): string | null {
	if (g.start?.dateTime) return g.start.dateTime;
	if (g.start?.date) return `${g.start.date}T00:00:00Z`;
	return null;
}

function googleEnd(g: import('@watts/calendar').GoogleEvent): string | null {
	if (g.end?.dateTime) return new Date(g.end.dateTime).toISOString();
	if (g.end?.date) return new Date(`${g.end.date}T00:00:00Z`).toISOString();
	return null;
}

/**
 * Pull events off the connected Google Calendar into the `events` table. Existing
 * events already linked by `googleCalendarEventId` are left alone (or refreshed
 * when `updateExisting` + Google's copy is newer). Recurring series contribute a
 * single row (the earliest upcoming instance). No-op when calendar credentials
 * are absent. Idempotent — safe to run repeatedly.
 */
export async function importEventsFromGoogle(db: WattsDb, opts: ImportFromGoogleOptions = {}) {
	const { createCalendarClient } = await import('@watts/calendar');
	const client = createCalendarClient();
	if (!client.enabled) {
		return { enabled: false as const, results: [] as ImportedEventSummary[] };
	}

	const sinceIso = opts.sinceIso ?? startOfTodayIso();
	const googleEvents = await client.listEvents({ timeMinIso: sinceIso, maxResults: 2500 });

	const existing = await db
		.select({
			id: Events.id,
			title: Events.title,
			startTime: Events.startTime,
			gcalId: Events.googleCalendarEventId,
			updatedAt: Events.updatedAt,
			lastSyncedAt: Events.lastSyncedAt,
		})
		.from(Events);
	const linkedByGcalId = new Map(
		existing.filter((e) => e.gcalId).map((e) => [e.gcalId as string, e]),
	);
	// Rows someone already typed into the website but that were never synced —
	// keyed by "title|YYYY-MM-DD" so an import adopts them instead of duplicating.
	const adoptable = new Map<string, (typeof existing)[number]>();
	for (const e of existing) {
		if (e.gcalId) continue;
		adoptable.set(`${e.title.trim().toLowerCase()}|${e.startTime.slice(0, 10)}`, e);
	}
	const adopted = new Set<string>();

	const labels = await db
		.select({ id: EventLabels.id, slug: EventLabels.slug, googleLabelId: EventLabels.googleLabelId })
		.from(EventLabels);
	const labelByGoogleId = new Map(
		labels.filter((l) => l.googleLabelId).map((l) => [l.googleLabelId as string, l.id]),
	);
	const labelBySlug = new Map(labels.map((l) => [l.slug, l.id]));

	const results: ImportedEventSummary[] = [];
	// Repeating events: instances of a master we already mirror are skipped; new
	// masters are collected and imported as whole series after the loop.
	const knownMasters = new Set(
		(await db.select({ g: EventSeries.googleCalendarEventId }).from(EventSeries))
			.map((s) => s.g)
			.filter((g): g is string => Boolean(g)),
	);
	const newSeries = new Map<string, import('@watts/calendar').GoogleEvent[]>();

	for (const g of googleEvents) {
		const start = googleStart(g);
		const title = g.summary?.trim() || '(untitled)';
		if (g.status === 'cancelled') {
			results.push({ googleCalendarEventId: g.id, title, start, action: 'skipped', reason: 'cancelled' });
			continue;
		}
		if (!start) {
			results.push({ googleCalendarEventId: g.id, title, start, action: 'skipped', reason: 'no start time' });
			continue;
		}

		if (g.recurringEventId) {
			if (knownMasters.has(g.recurringEventId)) {
				results.push({ googleCalendarEventId: g.id, title, start, action: 'skipped', reason: 'part of a linked repeating event' });
			} else {
				const list = newSeries.get(g.recurringEventId) ?? [];
				list.push(g);
				newSeries.set(g.recurringEventId, list);
			}
			continue;
		}

		const linked = linkedByGcalId.get(g.id);
		if (linked) {
			const gUpdated = g.updated ? new Date(g.updated).getTime() : 0;
			const ourStamp = new Date(linked.lastSyncedAt ?? linked.updatedAt).getTime();
			if (opts.updateExisting && gUpdated > ourStamp) {
				if (!opts.dryRun) {
					await db
						.update(Events)
						.set({
							title,
							description: g.description?.trim() || title,
							location: g.location?.trim() || 'TBA',
							startTime: new Date(start).toISOString(),
							endTime: googleEnd(g),
							allDay: Boolean(g.start?.date),
							timeZone: g.start?.timeZone ?? undefined,
							lastSyncedAt: new Date().toISOString(),
							updatedAt: new Date().toISOString(),
						})
						.where(eq(Events.id, linked.id));
				}
				results.push({ googleCalendarEventId: g.id, title, start, action: 'updated' });
			} else {
				results.push({ googleCalendarEventId: g.id, title, start, action: 'skipped', reason: 'already linked' });
			}
			continue;
		}

		// Adopt a matching website-only row rather than creating a duplicate.
		const adoptKey = `${title.toLowerCase()}|${start.slice(0, 10)}`;
		const twin = adoptable.get(adoptKey);
		if (twin && !adopted.has(twin.id)) {
			adopted.add(twin.id);
			if (!opts.dryRun) {
				await db
					.update(Events)
					.set({
						googleCalendarEventId: g.id,
						syncStatus: 'synced',
						lastSyncedAt: new Date().toISOString(),
						updatedAt: new Date().toISOString(),
					})
					.where(eq(Events.id, twin.id));
			}
			results.push({ googleCalendarEventId: g.id, title, start, action: 'updated', reason: 'linked existing row' });
			continue;
		}

		const labelId =
			(g.eventLabelId && labelByGoogleId.get(g.eventLabelId)) ||
			(g.extendedProperties?.shared?.wattsLabel &&
				labelBySlug.get(g.extendedProperties.shared.wattsLabel)) ||
			null;
		// All-day + uncategorised is almost always a holiday / break / academic-calendar
		// entry — import it hidden so it doesn't clutter the events feed. Staff can unhide.
		const allDay = Boolean(g.start?.date);
		const hidden = allDay && !labelId;

		if (!opts.dryRun) {
			const timeZone = g.start?.timeZone ?? 'America/New_York';
			await db.insert(Events).values({
				title,
				slug: eventSlug(title),
				description: g.description?.trim() || title,
				location: g.location?.trim() || 'TBA',
				startTime: new Date(start).toISOString(),
				endTime: googleEnd(g),
				allDay,
				hidden,
				timeZone,
				labelId,
				googleCalendarEventId: g.id,
				syncStatus: 'synced',
				lastSyncedAt: new Date().toISOString(),
				createdByUserId: opts.importedByUserId ?? null,
				active: true,
			});
		}
		results.push({
			googleCalendarEventId: g.id,
			title,
			start,
			action: 'imported',
			reason: hidden ? 'imported hidden (all-day, no category)' : labelId ? undefined : 'no category matched',
		});
	}

	// ── repeating events: one series per Google master ──
	const { HORIZON_DAYS } = await import('./event-series');
	const horizon = Date.now() + HORIZON_DAYS * 86_400_000;
	const labelFor = (g: import('@watts/calendar').GoogleEvent) =>
		(g.eventLabelId && labelByGoogleId.get(g.eventLabelId)) ||
		(g.extendedProperties?.shared?.wattsLabel && labelBySlug.get(g.extendedProperties.shared.wattsLabel)) ||
		null;
	const titleOf = (g: import('@watts/calendar').GoogleEvent) => g.summary?.trim() || '(untitled)';

	for (const [masterId, instances] of newSeries) {
		const master = await client.getEvent(masterId);
		const masterStart = master ? googleStart(master) : null;
		const live = instances.filter((g) => g.status !== 'cancelled' && googleStart(g));
		if (!master?.recurrence?.length || !masterStart || live.length === 0) {
			for (const g of instances) {
				results.push({
					googleCalendarEventId: g.id,
					title: titleOf(g),
					start: googleStart(g),
					action: 'skipped',
					reason: 'repeating event (could not read its rule)',
				});
			}
			continue;
		}

		const inWindow = live.filter((g) => new Date(googleStart(g)!).getTime() <= horizon);
		if (opts.dryRun) {
			for (const g of inWindow) {
				results.push({ googleCalendarEventId: g.id, title: titleOf(g), start: googleStart(g), action: 'imported', reason: 'repeating' });
			}
			continue;
		}

		const allDay = Boolean(master.start?.date);
		const [series] = await db
			.insert(EventSeries)
			.values({
				recurrence: master.recurrence,
				startTime: new Date(masterStart).toISOString(),
				endTime: googleEnd(master),
				timeZone: master.start?.timeZone ?? 'America/New_York',
				allDay,
				googleCalendarEventId: masterId,
				materializedUntil: new Date(horizon).toISOString(),
			})
			.returning();

		for (const g of inWindow) {
			const title = titleOf(g);
			const start = new Date(googleStart(g)!).toISOString();
			const o = g.originalStartTime;
			const originalStart = o?.dateTime
				? new Date(o.dateTime).toISOString()
				: o?.date
					? new Date(`${o.date}T00:00:00Z`).toISOString()
					: start;
			// An instance that differs from its master was edited on its own in Google.
			const override =
				originalStart !== start ||
				(g.summary ?? '') !== (master.summary ?? '') ||
				(g.description ?? '') !== (master.description ?? '') ||
				(g.location ?? '') !== (master.location ?? '');
			const labelId = labelFor(g);
			const fields = {
				seriesId: series!.id,
				originalStartTime: originalStart,
				seriesOverride: override,
				googleCalendarEventId: g.id,
				syncStatus: 'synced',
				lastSyncedAt: new Date().toISOString(),
			};

			// Adopt a row an older import made for this instance, or a typed-in twin.
			const twinKey = `${title.toLowerCase()}|${start.slice(0, 10)}`;
			const existingRow = linkedByGcalId.get(g.id) ?? (adopted.has(adoptable.get(twinKey)?.id ?? '') ? undefined : adoptable.get(twinKey));
			if (existingRow) {
				adopted.add(existingRow.id);
				await db.update(Events).set({ ...fields, updatedAt: new Date().toISOString() }).where(eq(Events.id, existingRow.id));
				results.push({ googleCalendarEventId: g.id, title, start, action: 'updated', reason: 'linked into repeating event' });
				continue;
			}

			await db.insert(Events).values({
				...fields,
				title,
				slug: eventSlug(title),
				description: g.description?.trim() || title,
				location: g.location?.trim() || 'TBA',
				startTime: start,
				endTime: googleEnd(g),
				allDay,
				hidden: allDay && !labelId,
				timeZone: g.start?.timeZone ?? series!.timeZone,
				labelId,
				createdByUserId: opts.importedByUserId ?? null,
				active: true,
			});
			results.push({ googleCalendarEventId: g.id, title, start, action: 'imported', reason: 'repeating' });
		}
	}

	return { enabled: true as const, results };
}

/**
 * Check a member into an event by their Discord id (QR-scan flow).
 * Invariants: event exists + active, member exists + active, not already checked
 * in, dues paid if the event requires them.
 */
export async function checkInMember(db: WattsDb, args: { eventId: string; discordId: string }) {
	const [event] = await db.select().from(Events).where(eq(Events.id, args.eventId)).limit(1);
	if (!event) throw new DomainError('NOT_FOUND', 'Event not found');
	if (!event.active) throw new DomainError('FORBIDDEN', 'Event is not active');

	const [member] = await db
		.select()
		.from(Members)
		.where(eq(Members.discordId, args.discordId))
		.limit(1);
	if (!member) throw new DomainError('NOT_FOUND', 'Member not found');
	if (!member.active) throw new DomainError('FORBIDDEN', 'Member is not active');

	const [existing] = await db
		.select()
		.from(EventAttendees)
		.where(and(eq(EventAttendees.eventId, args.eventId), eq(EventAttendees.memberId, member.id)))
		.limit(1);
	if (existing) throw new DomainError('CONFLICT', 'Member already checked in');

	if (event.requiresDues && !member.duesPaid) {
		throw new DomainError('FORBIDDEN', 'Dues payment required for this event');
	}

	const [attendee] = await db
		.insert(EventAttendees)
		.values({ eventId: args.eventId, memberId: member.id })
		.returning();
	return { attendee };
}
