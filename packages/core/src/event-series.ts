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
//   • edit any date → "This date only" (it becomes its own event) or "This date and
//     following" (the series splits there; a new time or rule re-lays the later dates)
//   • set "Does not repeat" → that date becomes a one-off, the later dates go
//   • delete / restore / permanently delete a single date
// Dates are topped up to a year ahead when the admin events list loads.

import * as rrulePkg from 'rrule';
import { and, asc, desc, eq, gte, inArray, lt, ne } from 'drizzle-orm';
import type { WattsDb } from '@watts/db';
import { EventAttendees, EventPhotos, EventSeries, Events } from '@watts/db/schema';
import {
	MAX_OCCURRENCES,
	buildRule,
	dateStamp,
	describeRule,
	exdateLine,
	exdateTimes,
	parseRule,
	parseStamp,
	rruleLine,
	utcStamp,
	utcToWall,
	wallToUtc,
	type Wall,
} from '@watts/calendar/recurrence';
import { DomainError } from './errors';
import { applyEventPatch, eventSlug, googlePayloadFor, syncEventToGoogle, type UpdateEventInput } from './events';

// rrule ships ESM (Next bundles it) and a UMD build (what Node loads for the bot,
// where only a default export exists) — take RRule from whichever we got.
const { RRule } = ((rrulePkg as { default?: typeof rrulePkg }).default ?? rrulePkg) as typeof rrulePkg;

type EventRow = typeof Events.$inferSelect;
type SeriesRow = typeof EventSeries.$inferSelect;

/** How far ahead dates exist as rows. */
export const HORIZON_DAYS = 365;
/** Top a series up once less than this much is created. */
const EXTEND_BEFORE_DAYS = 300;
const DAY = 86_400_000;

const iso = (t: number | string | Date) => new Date(t).toISOString();
const ms = (t: string | Date) => new Date(t).getTime();

// ─────────────────────────── expansion ───────────────────────────

interface SeriesTiming {
	recurrence: string[];
	startTime: string;
	timeZone: string;
	allDay: boolean;
}

/** All-day events are stored as UTC midnights, so their wall clock is UTC. */
const zoneOf = (s: { allDay: boolean; timeZone: string }) => (s.allDay ? 'UTC' : s.timeZone);
const floating = (w: Wall) => new Date(Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s));
const fromFloating = (d: Date): Wall => ({
	y: d.getUTCFullYear(),
	mo: d.getUTCMonth() + 1,
	d: d.getUTCDate(),
	h: d.getUTCHours(),
	mi: d.getUTCMinutes(),
	s: d.getUTCSeconds(),
});

/**
 * Start times (UTC ISO) of a series' dates between two instants, inclusive, minus
 * deleted dates. The rule runs in the event's own local time ("7 PM every Tuesday"
 * stays 7 PM across DST), then each date is converted to UTC.
 */
export function expandOccurrences(s: SeriesTiming, fromMs: number, toMs: number): string[] {
	const line = rruleLine(s.recurrence);
	const parts = parseRule(line);
	if (!line || !parts || toMs < fromMs) return [];
	const zone = zoneOf(s);
	const options = RRule.parseString(line.replace(/^RRULE:/iu, ''));
	options.dtstart = floating(utcToWall(s.startTime, zone));
	options.tzid = null;
	if (parts.until) {
		if (parts.until.includes('T')) {
			const real = parseStamp(parts.until, zone);
			options.until = real ? floating(utcToWall(real, zone)) : null;
		} else {
			// A bare date means "through that day".
			const d = parseStamp(parts.until, 'UTC');
			options.until = d ? floating({ ...utcToWall(d, 'UTC'), h: 23, mi: 59, s: 59 }) : null;
		}
	}
	const rule = new RRule(options);
	const ex = exdateTimes(s.recurrence, zone);
	const out: string[] = [];
	rule.between(floating(utcToWall(fromMs, zone)), floating(utcToWall(toMs, zone)), true, (d) => {
		const t = wallToUtc(fromFloating(d), zone).getTime();
		if (!ex.has(t)) out.push(iso(t));
		return out.length < MAX_OCCURRENCES;
	});
	return out;
}

/** Throws unless `recurrence` holds one RRULE we can expand. Returns the cleaned lines. */
export function validateRecurrence(recurrence: string[]): string[] {
	const lines = recurrence.map((l) => l.trim()).filter((l) => /^(RRULE|EXDATE)/iu.test(l));
	const rule = rruleLine(lines);
	if (!rule || !parseRule(rule)) {
		throw new DomainError('BAD_REQUEST', 'Repeat rule is not valid (expected an RRULE line)');
	}
	try {
		RRule.parseString(rule.replace(/^RRULE:/iu, ''));
	} catch {
		throw new DomainError('BAD_REQUEST', 'Repeat rule is not valid');
	}
	return lines;
}

/** Same rule, ignoring EXDATEs and the order of RRULE parts. */
function sameRule(a: readonly string[], b: readonly string[]): boolean {
	const norm = (r: readonly string[]) => {
		const p = parseRule(rruleLine(r));
		return p ? buildRule(p) : null;
	};
	return norm(a) === norm(b);
}

/** "Weekly on Tuesday, until May 1, 2027" — shown in the admin list. */
export function describeSeries(s: SeriesTiming): string | null {
	return describeRule(rruleLine(s.recurrence), utcToWall(s.startTime, zoneOf(s)), s.timeZone);
}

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

/** Latest active date — what new dates copy, and what the Google event shows. */
async function latestRow(db: WattsDb, seriesId: string): Promise<EventRow | null> {
	const [row] = await db
		.select()
		.from(Events)
		.where(and(eq(Events.seriesId, seriesId), eq(Events.active, true)))
		.orderBy(desc(Events.originalStartTime))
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
		await db
			.update(Events)
			.set({ syncStatus: result.status === 'skipped' ? 'skipped' : 'synced', lastSyncedAt: stamp })
			.where(eq(Events.seriesId, seriesId));
	} catch (err) {
		console.error('[syncSeriesToGoogle] failed for series', seriesId, err);
		await db.update(Events).set({ syncStatus: 'error' }).where(eq(Events.seriesId, seriesId));
	}
}

/** syncEventToGoogle for a date of a series: re-push the series. */
export async function syncOccurrenceToGoogle(db: WattsDb, row: EventRow) {
	await syncSeriesToGoogle(db, row.seriesId!);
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

/** UNTIL that ends a series just before `slot` (Google's "this and following" split). */
function untilBefore(slot: string, allDay: boolean): string {
	if (allDay) return dateStamp(utcToWall(ms(slot) - DAY, 'UTC'));
	return utcStamp(ms(slot) - 1000);
}

const exdatesBefore = (s: SeriesRow, slot: string) =>
	s.recurrence.filter((l) => /^EXDATE/iu.test(l) && [...exdateTimes([l], zoneOf(s))].every((t) => t < ms(slot)));
const exdatesFrom = (s: SeriesRow, slot: string) =>
	s.recurrence.filter((l) => /^EXDATE/iu.test(l) && !exdatesBefore(s, slot).includes(l));

/** End a series just before `slot`: COUNT becomes an UNTIL, later EXDATEs go. */
async function truncateBefore(db: WattsDb, series: SeriesRow, slot: string) {
	const parts = parseRule(rruleLine(series.recurrence))!;
	await db
		.update(EventSeries)
		.set({
			recurrence: [
				buildRule({ ...parts, count: undefined, until: untilBefore(slot, series.allDay) }),
				...exdatesBefore(series, slot),
			],
			updatedAt: iso(Date.now()),
		})
		.where(eq(EventSeries.id, series.id));
}

/**
 * Edit a date of a repeating event.
 *
 * - `this`: only this date changes. If the change is something Google shows (title,
 *   place, time, category…), the date leaves the series: its slot is skipped on the
 *   series (an EXDATE) and it becomes its own one-off event. Other changes (hidden,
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
	const ruleChanged = data.recurrence === null || (newRule !== null && !sameRule(newRule, series.recurrence));

	if (scope === 'this') {
		if (ruleChanged) {
			throw new DomainError('BAD_REQUEST', 'To change how an event repeats, choose "This date and following"');
		}
		if (changed.some((k) => GOOGLE_FIELDS.has(k))) {
			await addExdate(db, series, slot);
			await db.update(Events).set(detached()).where(eq(Events.id, row.id));
			await applyEventPatch(db, row.id, withoutRecurrence(data));
			await syncSeriesToGoogle(db, series.id);
			return { event: await syncEventToGoogle(db, row.id) };
		}
		await applyEventPatch(db, row.id, withoutRecurrence(data));
		const [after] = await db.select().from(Events).where(eq(Events.id, row.id)).limit(1);
		return { event: after ?? row };
	}

	const isFirst = ms(slot) <= ms(series.startTime);
	if (data.recurrence === null) return stopRepeatingFrom(db, series, row, data, isFirst);

	// The series this date and the later ones end up in.
	let target = series;
	if (!isFirst) {
		const oldParts = parseRule(rruleLine(series.recurrence))!;
		let rule = buildRule({ ...oldParts, until: oldParts.until });
		if (oldParts.count) {
			// Carry the remaining count over (COUNT includes deleted dates, so count without EXDATEs).
			const rruleOnly = { ...series, recurrence: [rruleLine(series.recurrence)!] };
			const used = expandOccurrences(rruleOnly, ms(series.startTime), ms(slot) - 1).length;
			rule = buildRule({ ...oldParts, count: Math.max(1, oldParts.count - used) });
		}
		const [fresh] = await db
			.insert(EventSeries)
			.values({
				recurrence: [rule, ...exdatesFrom(series, slot)],
				startTime: slot,
				endTime: row.endTime ? iso(ms(slot) + (ms(row.endTime) - ms(row.startTime))) : null,
				timeZone: series.timeZone,
				allDay: series.allDay,
				materializedUntil: series.materializedUntil,
			})
			.returning();
		target = fresh!;
		await truncateBefore(db, series, slot);
		await db
			.update(Events)
			.set({ seriesId: target.id, updatedAt: iso(Date.now()) })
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
		const oldZone = zoneOf(target);
		const newZone = t.allDay ? 'UTC' : t.timeZone;
		const from = utcToWall(slot, oldZone);
		const moved = utcToWall(t.start, newZone);
		const dayShift = Math.round(
			(Date.UTC(moved.y, moved.mo - 1, moved.d) - Date.UTC(from.y, from.mo - 1, from.d)) / DAY,
		);
		const shift = (instant: string | number) => {
			const w = utcToWall(instant, oldZone);
			const d = new Date(Date.UTC(w.y, w.mo - 1, w.d + dayShift));
			const day = { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate() };
			return wallToUtc({ ...day, h: moved.h, mi: moved.mi, s: moved.s }, newZone);
		};
		const start = iso(shift(target.startTime));
		// Same rule: deleted dates move with the series. New rule: start clean.
		const exdates = ruleChanged
			? []
			: [...exdateTimes(target.recurrence, oldZone)].map((x) =>
					exdateLine(shift(x), { allDay: t.allDay, timeZone: t.timeZone }),
				);
		const [updated] = await db
			.update(EventSeries)
			.set({
				startTime: start,
				endTime: t.dur != null ? iso(ms(start) + t.dur) : null,
				timeZone: t.timeZone,
				allDay: t.allDay,
				recurrence: [rruleLine(newRule ?? target.recurrence)!, ...exdates],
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
	return { event: await syncEventToGoogle(db, row.id) };
}

/** Permanently remove one date: it's skipped on the series. */
export async function hardDeleteSeriesOccurrence(db: WattsDb, row: EventRow) {
	const series = await loadSeries(db, row.seriesId!);
	await addExdate(db, series, row.originalStartTime ?? row.startTime);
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
