// Repeating events, set up from the event create / edit form.
//
// A series is one `event_series` row holding a Google-style `recurrence` array
// (RRULE, plus an EXDATE per deleted date) and the first date's times. On Google it
// is ONE recurring event. Here each date is still a normal `events` row — so check-in,
// photos and event pages work per date — linked by `series_id` + `original_start_time`
// (the date the rule gave it).
//
// What staff can do:
//   • create an event with a repeat rule → the dates are created a year ahead
//   • edit any date → "This date only" (it stays in the series; on Google its instance
//     gets an exception) or "This date and following" (the series splits there; a new
//     time or rule re-lays the later dates)
//   • set "Does not repeat" → that date becomes a one-off, the later dates go
//   • delete / restore / permanently delete a single date
// Dates are topped up to a year ahead when the admin events list loads.
//
// This file only materialises rows. What a recurrence means (parsing, expansion,
// COUNT / UNTIL / EXDATE, splitting, moving) is @watts/calendar/recurrence — rrule
// and Luxon over Google's `recurrence[]`, the single stored representation.

import { and, asc, desc, eq, gte, inArray, lt, ne } from 'drizzle-orm';
import type { WattsDb } from '@watts/db';
import { EventAttendees, EventPhotos, EventSeries, Events } from '@watts/db/schema';
import {
	describeRecurrence,
	exdateLine,
	expandOccurrences,
	moveSeries,
	recurrenceError,
	rruleLine,
	sameRule,
	splitRecurrence,
} from '@watts/calendar/recurrence';
import { DomainError } from './errors';
import { applyEventPatch, eventSlug, googlePayloadFor, syncEventToGoogle, type UpdateEventInput } from './events';

type EventRow = typeof Events.$inferSelect;
type SeriesRow = typeof EventSeries.$inferSelect;

/** How far ahead dates exist as rows. */
export const HORIZON_DAYS = 365;
/** Top a series up once less than this much is created. */
const EXTEND_BEFORE_DAYS = 300;
const DAY = 86_400_000;

const iso = (t: number | string | Date) => new Date(t).toISOString();
const ms = (t: string | Date) => new Date(t).getTime();

/** Throws unless `recurrence` is a usable rule. Returns the RRULE / EXDATE / RDATE lines. */
export function validateRecurrence(recurrence: string[]): string[] {
	const lines = recurrence.map((l) => l.trim()).filter((l) => /^(RRULE|EXDATE|RDATE)/iu.test(l));
	const error = recurrenceError(lines);
	if (error) throw new DomainError('BAD_REQUEST', error);
	return lines;
}

/** "Every week on Thursday until April 29, 2027" — shown in the admin list. */
export const describeSeries = describeRecurrence;

// ─────────────────────────── rows ───────────────────────────

const durationMs = (s: { startTime: string; endTime: string | null }) =>
	s.endTime ? ms(s.endTime) - ms(s.startTime) : null;

/** Fields a new date copies from the series' latest date. */
function cloneFields(t: EventRow) {
	return {
		title: t.title,
		slug: t.slug,
		description: t.description,
		location: t.location,
		committeeId: t.committeeId,
		flyerUrl: t.flyerUrl,
		rsvpLink: t.rsvpLink,
		requiresDues: t.requiresDues,
		labelId: t.labelId,
		isGlobal: t.isGlobal,
		hidden: t.hidden,
		createdByUserId: t.createdByUserId,
		pingCreatorOnUpdate: t.pingCreatorOnUpdate,
		notificationSettings: t.notificationSettings,
		active: true,
	};
}

/** Fields an edit carries to the other upcoming dates. Room reservations stay per date. */
const SERIES_FIELDS = [
	'title',
	'description',
	'location',
	'committeeId',
	'flyerUrl',
	'rsvpLink',
	'requiresDues',
	'labelId',
	'isGlobal',
	'hidden',
	'pingCreatorOnUpdate',
	'notificationSettings',
] as const;
const TIMING_FIELDS = ['startTime', 'endTime', 'allDay', 'timeZone'] as const;

function same(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (a == null || b == null) return (a ?? null) === (b ?? null);
	if (typeof a === 'object' || typeof b === 'object') {
		const sort = (o: unknown) => JSON.stringify(o, Object.keys((o ?? {}) as object).sort());
		return sort(a) === sort(b);
	}
	return false;
}

/** Which of an edit's fields actually differ from the row (the form sends everything). */
function changedKeys(row: EventRow, data: UpdateEventInput): string[] {
	const out: string[] = [];
	for (const k of [...SERIES_FIELDS, ...TIMING_FIELDS]) {
		const v = (data as Record<string, unknown>)[k];
		if (v === undefined) continue;
		const cur = (row as Record<string, unknown>)[k];
		if (k === 'startTime' || k === 'endTime') {
			if ((v ? ms(v as string) : null) !== (cur ? ms(cur as string) : null)) out.push(k);
		} else if (!same(v, cur)) out.push(k);
	}
	return out;
}

async function loadSeries(db: WattsDb, id: string): Promise<SeriesRow> {
	const [s] = await db.select().from(EventSeries).where(eq(EventSeries.id, id)).limit(1);
	if (!s) throw new DomainError('NOT_FOUND', 'Repeating event series not found');
	return s;
}

/** Latest regular (non-exception) date — what new dates copy, and what the Google event shows. */
async function latestRow(db: WattsDb, seriesId: string): Promise<EventRow | null> {
	const [row] = await db
		.select()
		.from(Events)
		.where(and(eq(Events.seriesId, seriesId), eq(Events.active, true)))
		.orderBy(asc(Events.seriesOverride), desc(Events.originalStartTime))
		.limit(1);
	return row ?? null;
}

async function insertOccurrences(db: WattsDb, series: SeriesRow, template: EventRow, starts: string[]) {
	if (starts.length === 0) return;
	const dur = durationMs(series);
	const rows = starts.map((st) => ({
		...cloneFields(template),
		timeZone: series.timeZone,
		allDay: series.allDay,
		startTime: st,
		endTime: dur != null ? iso(ms(st) + dur) : null,
		seriesId: series.id,
		originalStartTime: st,
		syncStatus: template.syncStatus,
		lastSyncedAt: template.lastSyncedAt,
	}));
	for (let i = 0; i < rows.length; i += 200) {
		await db.insert(Events).values(rows.slice(i, i + 200));
	}
}

const detached = () => ({
	seriesId: null,
	originalStartTime: null,
	seriesOverride: false,
	googleCalendarEventId: null,
	updatedAt: iso(Date.now()),
});

/**
 * Take dates out of a series. Rows with nothing attached are deleted; rows with
 * check-ins, photos or a live Discord event are archived and detached instead.
 */
async function removeOccurrences(db: WattsDb, rows: EventRow[]) {
	if (rows.length === 0) return;
	const ids = rows.map((r) => r.id);
	const [att, photos] = await Promise.all([
		db.selectDistinct({ id: EventAttendees.eventId }).from(EventAttendees).where(inArray(EventAttendees.eventId, ids)),
		db.selectDistinct({ id: EventPhotos.eventId }).from(EventPhotos).where(inArray(EventPhotos.eventId, ids)),
	]);
	const keep = new Set([...att, ...photos].map((r) => r.id));
	for (const r of rows) if (r.discordScheduledEventId) keep.add(r.id);
	const drop = ids.filter((id) => !keep.has(id));
	for (let i = 0; i < drop.length; i += 500) {
		await db.delete(Events).where(inArray(Events.id, drop.slice(i, i + 500)));
	}
	if (keep.size > 0) {
		await db
			.update(Events)
			.set({ ...detached(), active: false })
			.where(inArray(Events.id, [...keep]));
	}
}

/**
 * Re-lay the dates from `fromMs` on after the series' time or rule changed. Existing
 * rows are reused in order (keeping their ids, numbers and URLs); extras are removed
 * and missing dates created.
 */
async function relayOccurrences(db: WattsDb, series: SeriesRow, template: EventRow, fromMs: number) {
	const rows = await db
		.select()
		.from(Events)
		.where(and(eq(Events.seriesId, series.id), eq(Events.active, true), gte(Events.originalStartTime, iso(fromMs))))
		.orderBy(asc(Events.originalStartTime));
	const horizon = Date.now() + HORIZON_DAYS * DAY;
	const slots = expandOccurrences(series, fromMs, horizon);
	const dur = durationMs(series);
	const n = Math.min(rows.length, slots.length);
	for (let i = 0; i < n; i++) {
		const st = slots[i]!;
		await db
			.update(Events)
			.set({
				startTime: st,
				endTime: dur != null ? iso(ms(st) + dur) : null,
				originalStartTime: st,
				timeZone: series.timeZone,
				allDay: series.allDay,
				// New timing drops per-date exceptions, as on Google.
				seriesOverride: false,
				googleCalendarEventId: null,
				updatedAt: iso(Date.now()),
			})
			.where(eq(Events.id, rows[i]!.id));
	}
	await removeOccurrences(db, rows.slice(n));
	await insertOccurrences(db, series, template, slots.slice(n));
	await db
		.update(EventSeries)
		.set({ materializedUntil: iso(horizon), updatedAt: iso(Date.now()) })
		.where(eq(EventSeries.id, series.id));
}

// ─────────────────────────── create ───────────────────────────

/**
 * Make an existing event row the first date of a new series and create the rest of
 * the dates up to a year ahead. The caller syncs to Google after.
 */
export async function startSeriesFromEvent(db: WattsDb, eventId: string, recurrence: string[]) {
	const lines = validateRecurrence(recurrence);
	const [ev] = await db.select().from(Events).where(eq(Events.id, eventId)).limit(1);
	if (!ev) throw new DomainError('NOT_FOUND', 'Event not found');
	if (ev.seriesId) throw new DomainError('CONFLICT', 'Event already repeats');

	// A one-off already on Google is replaced by the repeating event.
	await deleteGoogleEvent(ev.googleCalendarEventId);

	const horizon = Date.now() + HORIZON_DAYS * DAY;
	const [created] = await db
		.insert(EventSeries)
		.values({
			recurrence: lines,
			startTime: ev.startTime,
			endTime: ev.endTime,
			timeZone: ev.timeZone,
			allDay: ev.allDay,
			materializedUntil: iso(horizon),
		})
		.returning();
	const series = created!;
	await db
		.update(Events)
		.set({ seriesId: series.id, originalStartTime: ev.startTime, googleCalendarEventId: null, updatedAt: iso(Date.now()) })
		.where(eq(Events.id, ev.id));

	// The first event is always the first date; the rest come from the rule. (Expansion
	// works to the second, so filter the first date out rather than starting 1 ms later.)
	const rest = expandOccurrences(series, ms(ev.startTime), horizon).filter((st) => ms(st) > ms(ev.startTime));
	await insertOccurrences(db, series, ev, rest);
	return series;
}

// ─────────────────────────── Google ───────────────────────────

async function calendarClient() {
	const { createCalendarClient } = await import('@watts/calendar');
	return createCalendarClient();
}

async function deleteGoogleEvent(id: string | null | undefined) {
	if (!id) return;
	try {
		await (await calendarClient()).deleteEvent(id);
	} catch (err) {
		console.error('[event-series] Google delete failed for', id, err);
	}
}

/** Push a series to Google as one recurring event and record the outcome on its dates. */
export async function syncSeriesToGoogle(db: WattsDb, seriesId: string) {
	const series = await loadSeries(db, seriesId);
	if (!series.active) return;
	const template = await latestRow(db, seriesId);
	if (!template) return;

	const stamp = iso(Date.now());
	try {
		const client = await calendarClient();
		const payload = {
			...(await googlePayloadFor(db, template)),
			wattsEventId: undefined,
			wattsSeriesId: series.id,
			start: series.startTime,
			end: series.endTime,
			timeZone: series.timeZone,
			allDay: series.allDay,
			recurrence: series.recurrence,
		};
		const result = series.googleCalendarEventId
			? await client.updateEvent(series.googleCalendarEventId, payload)
			: await client.createEvent(payload);
		const masterId = result.googleCalendarEventId ?? series.googleCalendarEventId ?? null;
		if (masterId !== series.googleCalendarEventId) {
			await db.update(EventSeries).set({ googleCalendarEventId: masterId, updatedAt: stamp }).where(eq(EventSeries.id, seriesId));
		}
		const status = result.status === 'skipped' ? 'skipped' : 'synced';
		await db
			.update(Events)
			.set({ syncStatus: status, lastSyncedAt: stamp })
			.where(and(eq(Events.seriesId, seriesId), eq(Events.seriesOverride, false)));
		// Dates edited on their own: (re)apply their exceptions on the recurring event.
		const exceptions = await db
			.select()
			.from(Events)
			.where(and(eq(Events.seriesId, seriesId), eq(Events.seriesOverride, true), eq(Events.active, true)));
		for (const row of exceptions) {
			if (status === 'synced' && masterId) await pushException(db, client, masterId, row);
			else await db.update(Events).set({ syncStatus: status, lastSyncedAt: stamp }).where(eq(Events.id, row.id));
		}
	} catch (err) {
		console.error('[syncSeriesToGoogle] failed for series', seriesId, err);
		await db.update(Events).set({ syncStatus: 'error' }).where(eq(Events.seriesId, seriesId));
	}
}

/**
 * Apply one date's own details to its instance of the recurring event — Google stores
 * that as an exception (and 'confirmed' brings back an instance that was cancelled).
 */
async function pushException(
	db: WattsDb,
	client: Awaited<ReturnType<typeof calendarClient>>,
	masterId: string,
	row: EventRow,
) {
	const stamp = iso(Date.now());
	try {
		const slot = row.originalStartTime ?? row.startTime;
		const instance = await client.findInstance(masterId, slot, row.allDay);
		if (!instance?.id) throw new Error('instance not found on Google');
		const result = await client.patchInstance(instance.id, {
			...(await googlePayloadFor(db, row)),
			status: 'confirmed',
		});
		if (!result) throw new Error('instance vanished on Google');
		await db
			.update(Events)
			.set({ googleCalendarEventId: instance.id, syncStatus: 'synced', lastSyncedAt: stamp })
			.where(eq(Events.id, row.id));
	} catch (err) {
		console.error('[pushException] failed for event', row.id, err);
		await db.update(Events).set({ syncStatus: 'error' }).where(eq(Events.id, row.id));
	}
}

/** syncEventToGoogle for a date of a series: its exception, or the whole recurring event. */
export async function syncOccurrenceToGoogle(db: WattsDb, row: EventRow) {
	const series = await loadSeries(db, row.seriesId!);
	if (row.seriesOverride && series.googleCalendarEventId && series.active) {
		await pushException(db, await calendarClient(), series.googleCalendarEventId, row);
	} else {
		await syncSeriesToGoogle(db, series.id);
	}
	const [updated] = await db.select().from(Events).where(eq(Events.id, row.id)).limit(1);
	return updated ?? row;
}

// ─────────────────────────── edit ───────────────────────────

/** "This date only" or "This date and following" — asked when editing a date of a series. */
export type SeriesEditScope = 'this' | 'following';

/** What Google shows — changing one of these on a single date makes it its own event. */
const GOOGLE_FIELDS = new Set<string>(['title', 'description', 'location', 'labelId', ...TIMING_FIELDS]);

/** Where the edited date lands: its new start / end / zone. */
function editedTiming(row: EventRow, data: UpdateEventInput) {
	const allDay = data.allDay ?? row.allDay;
	const timeZone = data.timeZone ?? row.timeZone;
	const start = data.startTime ? iso(data.startTime) : row.startTime;
	const end = data.endTime !== undefined ? (data.endTime ? iso(data.endTime) : null) : row.endTime;
	return { allDay, timeZone, start, dur: end ? ms(end) - ms(start) : null };
}

function withoutRecurrence(data: UpdateEventInput): UpdateEventInput {
	const { recurrence: _r, ...rest } = data;
	void _r;
	return rest;
}

function withoutTiming(data: UpdateEventInput): UpdateEventInput {
	const rest = { ...withoutRecurrence(data) };
	for (const k of TIMING_FIELDS) delete rest[k];
	return rest;
}

/** End a series just before `slot` (COUNT becomes an UNTIL, later EXDATEs go). */
async function truncateBefore(db: WattsDb, series: SeriesRow, slot: string) {
	await db
		.update(EventSeries)
		.set({ recurrence: splitRecurrence(series, slot).before, updatedAt: iso(Date.now()) })
		.where(eq(EventSeries.id, series.id));
}

/**
 * Edit a date of a repeating event.
 *
 * - `this`: only this date changes. If the change is something Google shows (title,
 *   place, time, category…), the date stays in the series and is pushed to Google as
 *   an exception on its instance of the recurring event. Other changes (hidden,
 *   room reservation…) just apply to this row.
 * - `following`: this date and every date after it change; earlier dates keep their
 *   details. Like Google, the series splits here (the old one ends the day before) —
 *   unless this is the first date, then the whole series changes. A new time or rule
 *   re-lays the dates from here, reusing the rows. `recurrence: null` stops the repeat
 *   from this date: it becomes a one-off and the later dates go.
 */
export async function updateSeriesOccurrence(
	db: WattsDb,
	row: EventRow,
	data: UpdateEventInput,
	scope: SeriesEditScope = 'this',
) {
	const series = await loadSeries(db, row.seriesId!);
	const slot = row.originalStartTime ?? row.startTime;
	const changed = changedKeys(row, data);
	const newRule = data.recurrence ? validateRecurrence(data.recurrence) : null;
	const ruleChanged =
		data.recurrence === null || (newRule !== null && !sameRule(rruleLine(newRule), rruleLine(series.recurrence)));

	if (scope === 'this') {
		if (ruleChanged) {
			throw new DomainError('BAD_REQUEST', 'To change how an event repeats, choose "This date and following"');
		}
		await applyEventPatch(db, row.id, withoutRecurrence(data));
		if (changed.some((k) => GOOGLE_FIELDS.has(k))) {
			// Stays in the series; on Google its instance gets an exception.
			await db.update(Events).set({ seriesOverride: true }).where(eq(Events.id, row.id));
			return { event: await syncEventToGoogle(db, row.id) };
		}
		const [after] = await db.select().from(Events).where(eq(Events.id, row.id)).limit(1);
		return { event: after ?? row };
	}

	const isFirst = ms(slot) <= ms(series.startTime);
	if (data.recurrence === null) return stopRepeatingFrom(db, series, row, data, isFirst);

	// The series this date and the later ones end up in.
	let target = series;
	if (!isFirst) {
		const { before, after } = splitRecurrence(series, slot);
		const [fresh] = await db
			.insert(EventSeries)
			.values({
				recurrence: after,
				startTime: slot,
				endTime: row.endTime ? iso(ms(slot) + (ms(row.endTime) - ms(row.startTime))) : null,
				timeZone: series.timeZone,
				allDay: series.allDay,
				materializedUntil: series.materializedUntil,
			})
			.returning();
		target = fresh!;
		await db
			.update(EventSeries)
			.set({ recurrence: before, updatedAt: iso(Date.now()) })
			.where(eq(EventSeries.id, series.id));
		await db
			.update(Events)
			.set({ seriesId: target.id, googleCalendarEventId: null, updatedAt: iso(Date.now()) })
			.where(and(eq(Events.seriesId, series.id), gte(Events.originalStartTime, slot)));
	}

	// This date's own fields (timing is handled by moving the series below).
	await applyEventPatch(db, row.id, withoutTiming(data));

	// The other dates in the target series: the series-wide fields that changed.
	const patch: Record<string, unknown> = {};
	for (const k of SERIES_FIELDS) {
		if (!changed.includes(k)) continue;
		const v = (data as Record<string, unknown>)[k];
		patch[k] = v ?? null;
		if (k === 'title') patch.slug = eventSlug(v as string);
	}
	if (Object.keys(patch).length > 0) {
		await db
			.update(Events)
			.set({ ...patch, updatedAt: iso(Date.now()) })
			.where(and(eq(Events.seriesId, target.id), ne(Events.id, row.id)));
	}

	const timingChanged = changed.some((k) => (TIMING_FIELDS as readonly string[]).includes(k));
	if (timingChanged || ruleChanged) {
		const t = editedTiming(row, data);
		const { startTime: start, recurrence } = moveSeries(target, slot, {
			start: t.start,
			timeZone: t.timeZone,
			allDay: t.allDay,
			rule: newRule ? rruleLine(newRule) : null,
		});
		const [updated] = await db
			.update(EventSeries)
			.set({
				startTime: start,
				endTime: t.dur != null ? iso(ms(start) + t.dur) : null,
				timeZone: t.timeZone,
				allDay: t.allDay,
				recurrence,
				updatedAt: iso(Date.now()),
			})
			.where(eq(EventSeries.id, target.id))
			.returning();
		const [template] = await db.select().from(Events).where(eq(Events.id, row.id)).limit(1);
		await relayOccurrences(db, updated!, template!, Math.min(ms(slot), ms(t.start)));
	}

	if (target.id !== series.id) await syncSeriesToGoogle(db, series.id);
	await syncSeriesToGoogle(db, target.id);
	const [after] = await db.select().from(Events).where(eq(Events.id, row.id)).limit(1);
	return { event: after ?? row };
}

/**
 * "Does not repeat" from this date: it becomes a one-off event and the later dates go.
 * Earlier dates stay in the series, which now ends the day before; from the first
 * date, the whole series is turned off.
 */
async function stopRepeatingFrom(
	db: WattsDb,
	series: SeriesRow,
	row: EventRow,
	data: UpdateEventInput,
	isFirst: boolean,
) {
	const slot = row.originalStartTime ?? row.startTime;
	const later = await db
		.select()
		.from(Events)
		.where(and(eq(Events.seriesId, series.id), gte(Events.originalStartTime, slot), ne(Events.id, row.id)));
	await removeOccurrences(db, later);
	await db.update(Events).set(detached()).where(eq(Events.id, row.id));
	await applyEventPatch(db, row.id, withoutRecurrence(data));

	if (isFirst) {
		await deleteGoogleEvent(series.googleCalendarEventId);
		await db
			.update(EventSeries)
			.set({ active: false, googleCalendarEventId: null, updatedAt: iso(Date.now()) })
			.where(eq(EventSeries.id, series.id));
	} else {
		await truncateBefore(db, series, slot);
		await syncSeriesToGoogle(db, series.id);
	}
	return { event: await syncEventToGoogle(db, row.id) };
}

// ─────────────────────────── delete / restore one date ───────────────────────────

async function addExdate(db: WattsDb, series: SeriesRow, slot: string) {
	const line = exdateLine(slot, { allDay: series.allDay, timeZone: series.timeZone });
	if (series.recurrence.includes(line)) return;
	await db
		.update(EventSeries)
		.set({ recurrence: [...series.recurrence, line], updatedAt: iso(Date.now()) })
		.where(eq(EventSeries.id, series.id));
}

/** Delete one date: archived here (restorable), skipped on Google (an EXDATE). */
export async function deleteSeriesOccurrence(db: WattsDb, row: EventRow) {
	const series = await loadSeries(db, row.seriesId!);
	await addExdate(db, series, row.originalStartTime ?? row.startTime);
	// An exception is its own instance on Google — cancel it too.
	if (row.seriesOverride) await deleteGoogleEvent(row.googleCalendarEventId);
	const stamp = iso(Date.now());
	await db
		.update(Events)
		.set({ active: false, syncStatus: 'synced', lastSyncedAt: stamp, updatedAt: stamp })
		.where(eq(Events.id, row.id));
	await syncSeriesToGoogle(db, series.id);
}

/**
 * Undo deleting a date. If the series still has that date it goes back in (its
 * EXDATE is dropped); otherwise it comes back as a one-off event.
 */
export async function restoreSeriesOccurrence(db: WattsDb, row: EventRow) {
	const series = await loadSeries(db, row.seriesId!);
	const slot = row.originalStartTime;
	let backInSeries = false;
	if (series.active && slot) {
		const line = exdateLine(slot, { allDay: series.allDay, timeZone: series.timeZone });
		const recurrence = series.recurrence.filter((l) => l !== line);
		const hit = expandOccurrences({ ...series, recurrence }, ms(slot) - 1000, ms(slot) + 1000);
		if (hit.some((s) => ms(s) === ms(slot))) {
			backInSeries = true;
			await db.update(EventSeries).set({ recurrence, updatedAt: iso(Date.now()) }).where(eq(EventSeries.id, series.id));
		}
	}
	await db
		.update(Events)
		.set({ active: true, updatedAt: iso(Date.now()), ...(backInSeries ? {} : detached()) })
		.where(eq(Events.id, row.id));
	if (!backInSeries) return { event: await syncEventToGoogle(db, row.id) };
	// Back in: re-push the recurring event (drops the EXDATE) and its exceptions.
	await syncSeriesToGoogle(db, series.id);
	const [after] = await db.select().from(Events).where(eq(Events.id, row.id)).limit(1);
	return { event: after ?? row };
}

/** Permanently remove one date: it's skipped on the series. */
export async function hardDeleteSeriesOccurrence(db: WattsDb, row: EventRow) {
	const series = await loadSeries(db, row.seriesId!);
	await addExdate(db, series, row.originalStartTime ?? row.startTime);
	if (row.seriesOverride) await deleteGoogleEvent(row.googleCalendarEventId);
	await db.delete(Events).where(eq(Events.id, row.id));
	if (series.active) await syncSeriesToGoogle(db, series.id);
}

// ─────────────────────────── keep a year of dates ───────────────────────────

/**
 * Create the next stretch of dates for series running low. Database-only: Google
 * already has the whole series. Each series is claimed with a compare-and-set, so
 * two callers can't double up. Returns how many rows were created.
 */
export async function extendRecurringSeries(db: WattsDb, now = Date.now()): Promise<number> {
	const due = await db
		.select()
		.from(EventSeries)
		.where(and(eq(EventSeries.active, true), lt(EventSeries.materializedUntil, iso(now + EXTEND_BEFORE_DAYS * DAY))));
	let created = 0;
	for (const s of due) {
		const horizon = now + HORIZON_DAYS * DAY;
		const [claimed] = await db
			.update(EventSeries)
			.set({ materializedUntil: iso(horizon), updatedAt: iso(now) })
			.where(and(eq(EventSeries.id, s.id), eq(EventSeries.materializedUntil, s.materializedUntil)))
			.returning();
		if (!claimed) continue;
		const template = await latestRow(db, s.id);
		if (!template) continue;
		const after = ms(s.materializedUntil);
		const starts = expandOccurrences(s, after, horizon).filter((st) => ms(st) > after);
		await insertOccurrences(db, claimed, template, starts);
		created += starts.length;
	}
	return created;
}

/** Every series with its summary line — for the admin list and form. */
export async function listSeries(db: WattsDb) {
	const rows = await db.select().from(EventSeries);
	return rows.map((s) => ({ ...s, summary: describeSeries(s) }));
}
