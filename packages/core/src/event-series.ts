// Repeating events, modelled on Google Calendar.
//
// A series is one `event_series` row holding Google's own `recurrence` array (RRULE +
// EXDATE lines) and the first occurrence's times (DTSTART). On Google it is ONE
// recurring master event. Here, each occurrence is still a normal `events` row — so
// check-in, attendance, photos, reminders and /events/[number] pages work per date —
// linked by `series_id` + `original_start_time` (Google's originalStartTime: the slot
// the rule gave it, which stays put if that one occurrence is moved).
//
// Rows exist up to `materialized_until` (a year ahead) and are topped up as time
// passes (extendRecurringSeries — the bot calls it on its sync loop).
//
// Edits and deletes follow Google's three choices:
//   this       — just this occurrence. On Google it becomes an instance exception
//                (events.series_override), or a cancelled slot (an EXDATE).
//   following  — split: the old series gets an UNTIL just before this slot, a new
//                series starts here. On the first occurrence it means "all".
//   all        — the whole series. Field changes reach every occurrence; a change of
//                time or rule moves the series and re-lays the upcoming occurrences.

import * as rrulePkg from 'rrule';
import { and, asc, desc, eq, gte, inArray, lt } from 'drizzle-orm';
import type { WattsDb } from '@watts/db';
import { EventAttendees, EventPhotos, EventSeries, Events } from '@watts/db/schema';
import {
	MAX_OCCURRENCES,
	buildRule,
	describeRule,
	exdateLine,
	exdateTimes,
	parseRule,
	parseStamp,
	rruleLine,
	untilBefore,
	utcToWall,
	wallToUtc,
	type Wall,
} from '@watts/calendar/recurrence';
import { DomainError } from './errors';
import {
	applyEventPatch,
	eventSlug,
	googlePayloadFor,
	syncEventToGoogle,
	type SeriesScope,
	type UpdateEventInput,
} from './events';

type EventRow = typeof Events.$inferSelect;
type SeriesRow = typeof EventSeries.$inferSelect;

/** How far ahead occurrences exist as rows. */
export const HORIZON_DAYS = 365;
/** Top a series up once less than this much is materialised. */
const EXTEND_BEFORE_DAYS = 300;
const DAY = 86_400_000;

// rrule ships ESM (Next bundles it) and a UMD build (what Node loads for the bot,
// where only a default export exists) — take RRule from whichever we got.
const { RRule } = ((rrulePkg as { default?: typeof rrulePkg }).default ?? rrulePkg) as typeof rrulePkg;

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
 * Occurrence starts (UTC ISO) of a series between two instants, inclusive, with its
 * EXDATEs removed. The rule is expanded in the event's own wall-clock time ("7 PM
 * every Tuesday" stays 7 PM across DST), then each slot is converted to UTC.
 */
export function expandOccurrences(
	s: SeriesTiming,
	fromMs: number,
	toMs: number,
	opts: { limit?: number; keepExdates?: boolean } = {},
): string[] {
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
	const ex = opts.keepExdates ? new Set<number>() : exdateTimes(s.recurrence, zone);
	const limit = opts.limit ?? MAX_OCCURRENCES;
	const out: string[] = [];
	rule.between(floating(utcToWall(fromMs, zone)), floating(utcToWall(toMs, zone)), true, (d) => {
		const t = wallToUtc(fromFloating(d), zone).getTime();
		if (!ex.has(t)) out.push(iso(t));
		return out.length < limit;
	});
	return out;
}

/** Throws unless `recurrence` holds one RRULE we can expand. Returns the cleaned lines. */
export function validateRecurrence(recurrence: string[]): string[] {
	const lines = recurrence.map((l) => l.trim()).filter((l) => /^(RRULE|EXDATE|RDATE)/iu.test(l));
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

const exdateLines = (r: readonly string[]) => r.filter((l) => /^EXDATE/iu.test(l.trim()));

/** Google's summary line for a series, e.g. "Weekly on Tuesday, until May 1, 2027". */
export function describeSeries(s: SeriesTiming): string | null {
	const zone = zoneOf(s);
	const w = utcToWall(s.startTime, zone);
	return describeRule(rruleLine(s.recurrence), w, s.timeZone);
}

// ─────────────────────────── rows ───────────────────────────

const durationMs = (s: { startTime: string; endTime: string | null }) =>
	s.endTime ? ms(s.endTime) - ms(s.startTime) : null;

/** Fields a new occurrence copies from its series' template row. */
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

/**
 * Fields an "all events" / "this and following" edit carries to the other
 * occurrences. Times are handled by moving the series; room reservations stay per date.
 */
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
/** What Google sees — a change to one of these makes a single occurrence an exception. */
const GOOGLE_FIELDS = new Set(['title', 'description', 'location', 'labelId', ...TIMING_FIELDS]);

function same(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (a == null || b == null) return (a ?? null) === (b ?? null);
	if (typeof a === 'object' || typeof b === 'object') {
		const sort = (o: unknown) =>
			JSON.stringify(o, Object.keys((o ?? {}) as object).sort());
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
			const a = v ? ms(v as string) : null;
			const b = cur ? ms(cur as string) : null;
			if (a !== b) out.push(k);
		} else if (!same(v, cur)) out.push(k);
	}
	return out;
}

async function loadSeries(db: WattsDb, id: string): Promise<SeriesRow> {
	const [s] = await db.select().from(EventSeries).where(eq(EventSeries.id, id)).limit(1);
	if (!s) throw new DomainError('NOT_FOUND', 'Repeating event series not found');
	return s;
}

/** Latest regular (non-exception) occurrence — what new occurrences copy. */
async function templateRow(db: WattsDb, seriesId: string): Promise<EventRow | null> {
	const [row] = await db
		.select()
		.from(Events)
		.where(and(eq(Events.seriesId, seriesId), eq(Events.active, true)))
		.orderBy(asc(Events.seriesOverride), desc(Events.originalStartTime))
		.limit(1);
	return row ?? null;
}

/** The occurrence whose title/description/category the Google master shows: the next regular one. */
async function masterRow(db: WattsDb, seriesId: string): Promise<EventRow | null> {
	const [next] = await db
		.select()
		.from(Events)
		.where(
			and(
				eq(Events.seriesId, seriesId),
				eq(Events.active, true),
				eq(Events.seriesOverride, false),
				gte(Events.startTime, iso(Date.now())),
			),
		)
		.orderBy(asc(Events.startTime))
		.limit(1);
	return next ?? templateRow(db, seriesId);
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
		seriesOverride: false,
		syncStatus: template.syncStatus,
		lastSyncedAt: template.lastSyncedAt,
	}));
	for (let i = 0; i < rows.length; i += 200) {
		await db.insert(Events).values(rows.slice(i, i + 200));
	}
}

/**
 * Take occurrences out of a series. Rows with nothing attached are deleted; rows with
 * check-ins, photos or a live Discord event are archived and detached instead (the bot
 * then removes the Discord event).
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

const detached = () => ({
	seriesId: null,
	originalStartTime: null,
	seriesOverride: false,
	googleCalendarEventId: null,
	updatedAt: iso(Date.now()),
});

/**
 * Re-lay a series' occurrences from `fromMs` on after its time or rule changed: the
 * existing rows are reused in order (keeping their ids, numbers and URLs), extra rows
 * are removed and missing ones created. Per-occurrence exceptions are reset, as on
 * Google when a series' timing changes.
 */
async function relayOccurrences(db: WattsDb, series: SeriesRow, template: EventRow, fromMs: number) {
	const rows = await db
		.select()
		.from(Events)
		.where(
			and(
				eq(Events.seriesId, series.id),
				eq(Events.active, true),
				gte(Events.originalStartTime, iso(fromMs)),
			),
		)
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
 * Turn an existing event row into the first occurrence of a new series and create
 * the rest of the occurrences up to the horizon. The caller syncs to Google after.
 */
export async function startSeriesFromEvent(db: WattsDb, eventId: string, recurrence: string[]) {
	const lines = validateRecurrence(recurrence);
	const [ev] = await db.select().from(Events).where(eq(Events.id, eventId)).limit(1);
	if (!ev) throw new DomainError('NOT_FOUND', 'Event not found');
	if (ev.seriesId) throw new DomainError('CONFLICT', 'Event already repeats');

	// A one-off already on Google is replaced by the recurring master.
	if (ev.googleCalendarEventId) {
		try {
			const { createCalendarClient } = await import('@watts/calendar');
			await createCalendarClient().deleteEvent(ev.googleCalendarEventId);
		} catch (err) {
			console.error('[startSeriesFromEvent] could not remove the old Google event', err);
		}
	}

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
		.set({
			seriesId: series.id,
			originalStartTime: ev.startTime,
			seriesOverride: false,
			googleCalendarEventId: null,
			updatedAt: iso(Date.now()),
		})
		.where(eq(Events.id, ev.id));

	// The first event is always the first occurrence (RFC 5545 DTSTART), even if the
	// rule wouldn't land on its date; the rest come from the rule.
	const rest = expandOccurrences(series, ms(ev.startTime) + 1, horizon);
	await insertOccurrences(db, series, ev, rest);
	return series;
}

// ─────────────────────────── Google sync ───────────────────────────

async function calendarClient() {
	const { createCalendarClient } = await import('@watts/calendar');
	return createCalendarClient();
}

/**
 * Push a series to Google as one recurring master (create or update), then re-push
 * its per-occurrence exceptions. Records the outcome on every occurrence row.
 */
export async function syncSeriesToGoogle(db: WattsDb, seriesId: string) {
	const series = await loadSeries(db, seriesId);
	if (!series.active) return;
	const template = await masterRow(db, seriesId);
	if (!template) return;

	const stamp = iso(Date.now());
	try {
		const client = await calendarClient();
		const base = await googlePayloadFor(db, template);
		const payload = {
			...base,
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
		const status = result.status === 'skipped' ? 'skipped' : 'synced';
		const masterId = result.googleCalendarEventId ?? series.googleCalendarEventId ?? null;

		if (masterId !== series.googleCalendarEventId) {
			await db
				.update(EventSeries)
				.set({ googleCalendarEventId: masterId, updatedAt: stamp })
				.where(eq(EventSeries.id, seriesId));
			// A new master means new instance ids.
			await db.update(Events).set({ googleCalendarEventId: null }).where(eq(Events.seriesId, seriesId));
		}
		await db
			.update(Events)
			.set({ syncStatus: status, lastSyncedAt: stamp })
			.where(and(eq(Events.seriesId, seriesId), eq(Events.seriesOverride, false)));

		if (status === 'synced' && masterId) {
			const overrides = await db
				.select()
				.from(Events)
				.where(and(eq(Events.seriesId, seriesId), eq(Events.seriesOverride, true), eq(Events.active, true)));
			for (const row of overrides) await pushInstance(db, client, masterId, row);
		} else if (status === 'skipped') {
			await db.update(Events).set({ syncStatus: 'skipped', lastSyncedAt: stamp }).where(eq(Events.seriesId, seriesId));
		}
	} catch (err) {
		console.error('[syncSeriesToGoogle] failed for series', seriesId, err);
		await db.update(Events).set({ syncStatus: 'error' }).where(eq(Events.seriesId, seriesId));
	}
}

/** Write one occurrence's own details onto its Google instance (an exception). */
async function pushInstance(
	db: WattsDb,
	client: Awaited<ReturnType<typeof calendarClient>>,
	masterId: string,
	row: EventRow,
) {
	const stamp = iso(Date.now());
	try {
		let instanceId = row.googleCalendarEventId?.startsWith(`${masterId}_`) ? row.googleCalendarEventId : null;
		if (!instanceId && row.originalStartTime) {
			instanceId = (await client.findInstance(masterId, row.originalStartTime, row.allDay))?.id ?? null;
		}
		if (!instanceId) throw new Error('instance not found on Google');
		const payload = await googlePayloadFor(db, row);
		const result = await client.patchInstance(instanceId, { ...payload, status: 'confirmed' });
		if (!result) throw new Error('instance vanished on Google');
		await db
			.update(Events)
			.set({ googleCalendarEventId: instanceId, syncStatus: 'synced', lastSyncedAt: stamp })
			.where(eq(Events.id, row.id));
	} catch (err) {
		console.error('[pushInstance] failed for event', row.id, err);
		await db.update(Events).set({ syncStatus: 'error' }).where(eq(Events.id, row.id));
	}
}

/** syncEventToGoogle for an occurrence: its exception, or the whole series' master. */
export async function syncOccurrenceToGoogle(db: WattsDb, row: EventRow) {
	const series = await loadSeries(db, row.seriesId!);
	if (row.seriesOverride && series.googleCalendarEventId && series.active) {
		await pushInstance(db, await calendarClient(), series.googleCalendarEventId, row);
	} else {
		await syncSeriesToGoogle(db, series.id);
	}
	const [updated] = await db.select().from(Events).where(eq(Events.id, row.id)).limit(1);
	return updated ?? row;
}

async function deleteGoogleEvent(id: string | null | undefined) {
	if (!id) return;
	try {
		await (await calendarClient()).deleteEvent(id);
	} catch (err) {
		console.error('[event-series] Google delete failed for', id, err);
	}
}

// ─────────────────────────── edit ───────────────────────────

function withoutRecurrence(data: UpdateEventInput): UpdateEventInput {
	const { recurrence: _recurrence, ...rest } = data;
	void _recurrence;
	return rest;
}

function withoutTiming(data: UpdateEventInput): UpdateEventInput {
	const rest = { ...withoutRecurrence(data) };
	for (const k of TIMING_FIELDS) delete rest[k];
	return rest;
}

/** Bulk-apply the series-wide fields that changed to other occurrences. */
async function propagateFields(db: WattsDb, ids: string[], data: UpdateEventInput, changed: string[]) {
	if (ids.length === 0) return;
	const patch: Record<string, unknown> = {};
	for (const k of SERIES_FIELDS) {
		if (!changed.includes(k)) continue;
		const v = (data as Record<string, unknown>)[k];
		patch[k] = v ?? null;
		if (k === 'title') patch.slug = eventSlug(v as string);
	}
	if (Object.keys(patch).length === 0) return;
	patch.updatedAt = iso(Date.now());
	for (let i = 0; i < ids.length; i += 500) {
		await db.update(Events).set(patch).where(inArray(Events.id, ids.slice(i, i + 500)));
	}
}

/** Where an occurrence lands after an edit: its new start / end / zone. */
function editedTiming(row: EventRow, data: UpdateEventInput) {
	const allDay = data.allDay ?? row.allDay;
	const timeZone = data.timeZone ?? row.timeZone;
	const start = data.startTime ? iso(data.startTime) : row.startTime;
	const end = data.endTime !== undefined ? (data.endTime ? iso(data.endTime) : null) : row.endTime;
	return { allDay, timeZone, start, end, dur: end ? ms(end) - ms(start) : null };
}

/**
 * Move a series the way Google does when one occurrence's time changes for all
 * events: the first date shifts by as many days as that occurrence moved, at its
 * new time of day. EXDATEs move with it so cancelled dates stay cancelled.
 */
function movedSeriesStart(series: SeriesRow, row: EventRow, t: ReturnType<typeof editedTiming>) {
	const oldZone = zoneOf(series);
	const newZone = t.allDay ? 'UTC' : t.timeZone;
	const slot = utcToWall(row.originalStartTime ?? row.startTime, oldZone);
	const moved = utcToWall(t.start, newZone);
	const dayShift = Math.round(
		(Date.UTC(moved.y, moved.mo - 1, moved.d) - Date.UTC(slot.y, slot.mo - 1, slot.d)) / DAY,
	);
	const shift = (instant: string | number) => {
		const w = utcToWall(instant, oldZone);
		const d = new Date(Date.UTC(w.y, w.mo - 1, w.d + dayShift));
		return wallToUtc(
			{ y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: moved.h, mi: moved.mi, s: moved.s },
			newZone,
		);
	};
	return { start: iso(shift(series.startTime)), shift };
}

/**
 * Edit an occurrence of a repeating event with Google's three scopes. `row` is the
 * occurrence being edited; `data` is the form (fields that didn't change are ignored).
 */
export async function updateSeriesOccurrence(
	db: WattsDb,
	row: EventRow,
	data: UpdateEventInput,
	scope: SeriesScope,
) {
	const series = await loadSeries(db, row.seriesId!);
	const changed = changedKeys(row, data);
	const timingChanged = changed.some((k) => (TIMING_FIELDS as readonly string[]).includes(k));
	const stopRepeating = data.recurrence === null;
	const ruleChanged =
		data.recurrence !== undefined &&
		(stopRepeating || !sameRule(validateRecurrence(data.recurrence!), series.recurrence));

	if (scope === 'this') {
		if (ruleChanged) {
			throw new DomainError(
				'BAD_REQUEST',
				'To change how an event repeats, apply it to "This and following events" or "All events"',
			);
		}
		await applyEventPatch(db, row.id, withoutRecurrence(data));
		if (changed.some((k) => GOOGLE_FIELDS.has(k))) {
			await db.update(Events).set({ seriesOverride: true }).where(eq(Events.id, row.id));
		}
		return { event: await syncEventToGoogle(db, row.id) };
	}

	const slot = row.originalStartTime ?? row.startTime;
	if (scope === 'following' && ms(slot) <= ms(series.startTime)) scope = 'all';

	if (scope === 'all') {
		if (stopRepeating) return collapseSeries(db, series, row, data);
		await applyEventPatch(db, row.id, withoutTiming(data));
		const others = await db
			.select({ id: Events.id })
			.from(Events)
			.where(eq(Events.seriesId, series.id));
		await propagateFields(
			db,
			others.map((o) => o.id).filter((id) => id !== row.id),
			data,
			changed,
		);

		if (timingChanged || ruleChanged) {
			const t = editedTiming(row, data);
			const { start, shift } = movedSeriesStart(series, row, t);
			const zone = zoneOf(series);
			// Rule unchanged: cancelled dates move with the series. New rule: start clean.
			const exdates = ruleChanged
				? []
				: [...exdateTimes(series.recurrence, zone)].map((x) =>
						exdateLine(shift(x), { allDay: t.allDay, timeZone: t.timeZone }),
					);
			const rule = ruleChanged ? rruleLine(validateRecurrence(data.recurrence!))! : rruleLine(series.recurrence)!;
			const [moved] = await db
				.update(EventSeries)
				.set({
					startTime: start,
					endTime: t.dur != null ? iso(ms(start) + t.dur) : null,
					timeZone: t.timeZone,
					allDay: t.allDay,
					recurrence: [rule, ...exdates],
					updatedAt: iso(Date.now()),
				})
				.where(eq(EventSeries.id, series.id))
				.returning();
			const [template] = await db.select().from(Events).where(eq(Events.id, row.id)).limit(1);
			await relayOccurrences(db, moved!, template!, Math.min(Date.now(), ms(slot), ms(t.start)));
		}
		await syncSeriesToGoogle(db, series.id);
		const [updated] = await db.select().from(Events).where(eq(Events.id, row.id)).limit(1);
		return { event: updated ?? row };
	}

	// ── this and following: split the series at this occurrence ──
	const oldParts = parseRule(rruleLine(series.recurrence))!;
	const zone = zoneOf(series);
	const allEx = exdateLines(series.recurrence);
	const exBefore = allEx.filter((l) => [...exdateTimes([l], zone)].every((t) => t < ms(slot)));
	const exFrom = allEx.filter((l) => !exBefore.includes(l));

	// The old series now ends just before this slot (COUNT becomes UNTIL).
	const truncated = [
		buildRule({ ...oldParts, count: undefined, until: untilBefore(slot, { allDay: series.allDay }) }),
		...exBefore,
	];
	await db
		.update(EventSeries)
		.set({ recurrence: truncated, updatedAt: iso(Date.now()) })
		.where(eq(EventSeries.id, series.id));

	const later = await db
		.select()
		.from(Events)
		.where(and(eq(Events.seriesId, series.id), gte(Events.originalStartTime, slot)));

	if (stopRepeating) {
		// "Does not repeat" from here: this occurrence becomes a one-off, later ones go.
		await removeOccurrences(
			db,
			later.filter((r) => r.id !== row.id),
		);
		await db.update(Events).set(detached()).where(eq(Events.id, row.id));
		await applyEventPatch(db, row.id, withoutRecurrence(data));
		await syncSeriesToGoogle(db, series.id);
		return { event: await syncEventToGoogle(db, row.id) };
	}

	let newRule: string;
	if (ruleChanged) newRule = rruleLine(validateRecurrence(data.recurrence!))!;
	else if (oldParts.count) {
		// Carry the remaining count over (COUNT includes cancelled dates, so keep them).
		const used = expandOccurrences(series, ms(series.startTime), ms(slot) - 1, { keepExdates: true }).length;
		newRule = buildRule({ ...oldParts, count: Math.max(1, oldParts.count - used) });
	} else newRule = buildRule(oldParts);

	const t = editedTiming(row, data);
	const newStart = timingChanged ? t.start : slot;
	const [fresh] = await db
		.insert(EventSeries)
		.values({
			recurrence: [newRule, ...(ruleChanged ? [] : exFrom)],
			startTime: newStart,
			endTime: t.dur != null ? iso(ms(newStart) + t.dur) : null,
			timeZone: t.timeZone,
			allDay: t.allDay,
			materializedUntil: series.materializedUntil,
		})
		.returning();

	const laterIds = later.map((r) => r.id);
	for (let i = 0; i < laterIds.length; i += 500) {
		await db
			.update(Events)
			.set({ seriesId: fresh!.id, googleCalendarEventId: null, updatedAt: iso(Date.now()) })
			.where(inArray(Events.id, laterIds.slice(i, i + 500)));
	}
	await applyEventPatch(db, row.id, withoutTiming(data));
	await propagateFields(
		db,
		laterIds.filter((id) => id !== row.id),
		data,
		changed,
	);
	if (timingChanged || ruleChanged) {
		const [template] = await db.select().from(Events).where(eq(Events.id, row.id)).limit(1);
		await relayOccurrences(db, fresh!, template!, Math.min(ms(slot), ms(newStart)));
	}

	await syncSeriesToGoogle(db, series.id);
	await syncSeriesToGoogle(db, fresh!.id);
	const [updated] = await db.select().from(Events).where(eq(Events.id, row.id)).limit(1);
	return { event: updated ?? row };
}

/**
 * "Does not repeat" for all events: like Google, the series becomes this one event.
 * Upcoming occurrences go; past ones stay as one-off events (they hold check-ins).
 */
async function collapseSeries(db: WattsDb, series: SeriesRow, row: EventRow, data: UpdateEventInput) {
	const rows = await db.select().from(Events).where(eq(Events.seriesId, series.id));
	const now = Date.now();
	const others = rows.filter((r) => r.id !== row.id);
	const past = others.filter((r) => ms(r.startTime) < now);
	await removeOccurrences(
		db,
		others.filter((r) => ms(r.startTime) >= now),
	);
	const detach = [row.id, ...past.map((r) => r.id)];
	await db.update(Events).set(detached()).where(inArray(Events.id, detach));
	await applyEventPatch(db, row.id, withoutRecurrence(data));

	await deleteGoogleEvent(series.googleCalendarEventId);
	await db
		.update(EventSeries)
		.set({ active: false, googleCalendarEventId: null, updatedAt: iso(now) })
		.where(eq(EventSeries.id, series.id));

	for (const p of past) if (p.active) await syncEventToGoogle(db, p.id);
	return { event: await syncEventToGoogle(db, row.id) };
}

// ─────────────────────────── delete / restore ───────────────────────────

/** Delete an occurrence with Google's three scopes. The occurrence itself is archived (restorable). */
export async function deleteSeriesOccurrence(db: WattsDb, row: EventRow, scope: SeriesScope) {
	const series = await loadSeries(db, row.seriesId!);
	const slot = row.originalStartTime ?? row.startTime;
	const stamp = iso(Date.now());
	if (scope === 'following' && ms(slot) <= ms(series.startTime)) scope = 'all';

	const archive = () =>
		db
			.update(Events)
			.set({ active: false, syncStatus: 'synced', lastSyncedAt: stamp, updatedAt: stamp })
			.where(eq(Events.id, row.id));

	if (scope === 'this') {
		// A cancelled slot is an EXDATE on the master, exactly as Google records it.
		const line = exdateLine(slot, { allDay: series.allDay, timeZone: series.timeZone });
		if (!series.recurrence.includes(line)) {
			await db
				.update(EventSeries)
				.set({ recurrence: [...series.recurrence, line], updatedAt: stamp })
				.where(eq(EventSeries.id, series.id));
		}
		if (row.seriesOverride) await deleteGoogleEvent(row.googleCalendarEventId);
		await archive();
		await syncSeriesToGoogle(db, series.id);
		return;
	}

	const rows = await db.select().from(Events).where(eq(Events.seriesId, series.id));
	if (scope === 'following') {
		const parts = parseRule(rruleLine(series.recurrence))!;
		const zone = zoneOf(series);
		const keepEx = exdateLines(series.recurrence).filter((l) =>
			[...exdateTimes([l], zone)].every((t) => t < ms(slot)),
		);
		await db
			.update(EventSeries)
			.set({
				recurrence: [
					buildRule({ ...parts, count: undefined, until: untilBefore(slot, { allDay: series.allDay }) }),
					...keepEx,
				],
				updatedAt: stamp,
			})
			.where(eq(EventSeries.id, series.id));
		await archive();
		await removeOccurrences(
			db,
			rows.filter((r) => r.id !== row.id && r.originalStartTime && ms(r.originalStartTime) > ms(slot)),
		);
		await syncSeriesToGoogle(db, series.id);
		return;
	}

	// all
	await archive();
	await removeOccurrences(
		db,
		rows.filter((r) => r.id !== row.id),
	);
	await deleteGoogleEvent(series.googleCalendarEventId);
	await db
		.update(EventSeries)
		.set({ active: false, googleCalendarEventId: null, updatedAt: stamp })
		.where(eq(EventSeries.id, series.id));
}

/**
 * Undo an archive. If the series still has this slot, the occurrence goes back into
 * it (its EXDATE is dropped); otherwise it comes back as a one-off event.
 */
export async function restoreSeriesOccurrence(db: WattsDb, row: EventRow) {
	const series = await loadSeries(db, row.seriesId!);
	const slot = row.originalStartTime;
	const stamp = iso(Date.now());
	let backInSeries = false;
	if (series.active && slot) {
		const line = exdateLine(slot, { allDay: series.allDay, timeZone: series.timeZone });
		const recurrence = series.recurrence.filter((l) => l !== line);
		const hit = expandOccurrences({ ...series, recurrence }, ms(slot) - 1000, ms(slot) + 1000);
		if (hit.some((s) => ms(s) === ms(slot))) {
			backInSeries = true;
			await db.update(EventSeries).set({ recurrence, updatedAt: stamp }).where(eq(EventSeries.id, series.id));
		}
	}
	await db
		.update(Events)
		.set({ active: true, updatedAt: stamp, ...(backInSeries ? {} : detached()) })
		.where(eq(Events.id, row.id));
	return { event: await syncEventToGoogle(db, row.id) };
}

/** Permanently remove one occurrence: its slot is cancelled on the series. */
export async function hardDeleteSeriesOccurrence(db: WattsDb, row: EventRow) {
	const series = await loadSeries(db, row.seriesId!);
	const slot = row.originalStartTime ?? row.startTime;
	const line = exdateLine(slot, { allDay: series.allDay, timeZone: series.timeZone });
	if (!series.recurrence.includes(line)) {
		await db
			.update(EventSeries)
			.set({ recurrence: [...series.recurrence, line], updatedAt: iso(Date.now()) })
			.where(eq(EventSeries.id, series.id));
	}
	if (row.seriesOverride) await deleteGoogleEvent(row.googleCalendarEventId);
	await db.delete(Events).where(eq(Events.id, row.id));
	if (series.active) await syncSeriesToGoogle(db, series.id);
}

// ─────────────────────────── keep a year of occurrences ───────────────────────────

/**
 * Create the next stretch of occurrences for series running low (less than ~10
 * months materialised). Database-only: Google already has the whole series. Safe to
 * run from several places at once — each series is claimed with a compare-and-set.
 * Returns how many occurrence rows were created.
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
		const template = await templateRow(db, s.id);
		if (!template) continue;
		const starts = expandOccurrences(s, ms(s.materializedUntil) + 1, horizon);
		await insertOccurrences(db, claimed, template, starts);
		created += starts.length;
	}
	return created;
}

/** Every series, with Google's summary line — for the admin list and event pages. */
export async function listSeries(db: WattsDb) {
	const rows = await db.select().from(EventSeries);
	return rows.map((s) => ({ ...s, summary: describeSeries(s) }));
}
