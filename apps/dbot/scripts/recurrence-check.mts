/**
 * Checks for repeating events (@watts/core/event-series + @watts/calendar/recurrence):
 * rule expansion (DST, nth weekday, EXDATE, UNTIL, COUNT), Google's preset list and
 * summary text, then the full series lifecycle against a real database — create,
 * edit "this / following / all", move, change the rule, delete, restore, top-up,
 * collapse, and the one-per-series feed view. Google is not configured here, so
 * the calendar client is the no-op one.
 *
 *   pnpm db:reset                                   # wipe + migrate + seed
 *   pnpm --filter @watts/bot check:recurrence
 *
 * Cleans up after itself. Exits non-zero if any case fails.
 */
import { loadRootEnv } from '@watts/config/load-env';

loadRootEnv();

import { and, eq, inArray } from 'drizzle-orm';
import { createNodePgClient } from '@watts/db/node';
import { EventSeries, Events } from '@watts/db/schema';
import {
	createEvent,
	deleteEvent,
	listActiveEvents,
	nextOccurrenceOnly,
	restoreEvent,
	updateEvent,
} from '@watts/core/events';
import { describeSeries, expandOccurrences, extendRecurringSeries } from '@watts/core/event-series';
import {
	describeRule,
	exdateLine,
	matchPreset,
	presetRule,
	repeatPresets,
	untilBefore,
	untilForDate,
	utcToWall,
	wallToUtc,
	weekdayOf,
} from '@watts/calendar/recurrence';

let failures = 0;
function check(label: string, ok: boolean, detail: unknown = '') {
	console.log(`${ok ? '  PASS' : '✗ FAIL'}  ${label}${!ok && detail !== '' ? `\n         ${JSON.stringify(detail)}` : ''}`);
	if (!ok) failures++;
}
const eq_ = (label: string, got: unknown, want: unknown) =>
	check(label, JSON.stringify(got) === JSON.stringify(want), { got, want });

const NY = 'America/New_York';
const local = (isos: string[]) =>
	isos.map((i) =>
		new Date(i).toLocaleString('en-US', {
			timeZone: NY,
			weekday: 'short',
			month: 'short',
			day: 'numeric',
			hour: 'numeric',
			minute: '2-digit',
		}),
	);

// ───────────────────────── pure: rules ─────────────────────────
console.log('\nRepeat rules\n');
{
	const weekly = { recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU'], startTime: '2026-10-20T23:00:00.000Z', timeZone: NY, allDay: false };
	eq_(
		'weekly 7 PM stays 7 PM across the November DST change',
		local(expandOccurrences(weekly, Date.parse('2026-10-20T00:00Z'), Date.parse('2026-11-12T00:00Z'))),
		['Tue, Oct 20, 7:00 PM', 'Tue, Oct 27, 7:00 PM', 'Tue, Nov 3, 7:00 PM', 'Tue, Nov 10, 7:00 PM'],
	);
	const ex = exdateLine('2026-11-04T00:00:00.000Z', { allDay: false, timeZone: NY });
	eq_('EXDATE written Google-style', ex, 'EXDATE;TZID=America/New_York:20261103T190000');
	eq_(
		'EXDATE removes that date',
		expandOccurrences({ ...weekly, recurrence: [...weekly.recurrence, ex] }, Date.parse('2026-10-20T00:00Z'), Date.parse('2026-11-12T00:00Z')).length,
		3,
	);
	const until = untilForDate({ y: 2026, mo: 11, d: 3 }, { allDay: false, timeZone: NY });
	eq_('UNTIL = end of the local day in UTC', until, '20261104T045959Z');
	eq_('UNTIL includes its last day', expandOccurrences({ ...weekly, recurrence: [`RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=${until}`] }, 0, Date.parse('2027-12-01')).length, 3);
	eq_('COUNT', expandOccurrences({ ...weekly, recurrence: ['RRULE:FREQ=WEEKLY;COUNT=5'] }, 0, Date.parse('2027-12-01')).length, 5);
	eq_(
		'monthly on the second Tuesday',
		local(expandOccurrences({ recurrence: ['RRULE:FREQ=MONTHLY;BYDAY=2TU'], startTime: '2026-10-13T22:00:00Z', timeZone: NY, allDay: false }, 0, Date.parse('2027-01-31'))),
		['Tue, Oct 13, 6:00 PM', 'Tue, Nov 10, 6:00 PM', 'Tue, Dec 8, 6:00 PM', 'Tue, Jan 12, 6:00 PM'],
	);
	eq_(
		'all-day yearly stays on its date',
		expandOccurrences({ recurrence: ['RRULE:FREQ=YEARLY'], startTime: '2026-11-11T00:00:00.000Z', timeZone: NY, allDay: true }, 0, Date.parse('2028-12-31')),
		['2026-11-11T00:00:00.000Z', '2027-11-11T00:00:00.000Z', '2028-11-11T00:00:00.000Z'],
	);
	eq_('untilBefore (timed)', untilBefore('2026-11-04T00:00:00.000Z', { allDay: false }), '20261103T235959Z');
	eq_('untilBefore (all-day)', untilBefore('2027-11-11T00:00:00.000Z', { allDay: true }), '20271110');

	const start = { y: 2026, mo: 10, d: 27 };
	eq_(
		'Google\'s preset list for Tue Oct 27',
		repeatPresets(start).map((p) => p.label),
		['Does not repeat', 'Daily', 'Weekly on Tuesday', 'Monthly on the last Tuesday', 'Annually on October 27', 'Every weekday (Monday to Friday)', 'Custom…'],
	);
	eq_('monthly preset rule', presetRule('monthly', { y: 2026, mo: 10, d: 13 }), 'RRULE:FREQ=MONTHLY;BYDAY=2TU');
	eq_('stored rule → preset (part order ignored)', matchPreset('RRULE:BYDAY=TU;FREQ=WEEKLY', start), 'weekly');
	eq_('stored rule → custom', matchPreset('RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU', start), 'custom');
	eq_('summary: weekly', describeSeries(weekly), 'Weekly on Tuesday');
	eq_('summary: every 2 weeks', describeRule('RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE', start), 'Every 2 weeks on Monday and Wednesday');
	eq_('summary: weekdays', describeRule(presetRule('weekdays', start), start), 'Every weekday');
	eq_('summary: until', describeRule(`RRULE:FREQ=DAILY;UNTIL=${until}`, start, NY), 'Daily, until Nov 3, 2026');
	eq_('summary: count', describeRule('RRULE:FREQ=MONTHLY;BYMONTHDAY=15;COUNT=6', start), 'Monthly on day 15, 6 times');
}

// ───────────────────────── database lifecycle ─────────────────────────
if (!process.env.DATABASE_URL) {
	console.log('\n(no DATABASE_URL — skipping the database checks)');
	process.exit(failures ? 1 : 0);
}
const { db, end } = createNodePgClient({ url: process.env.DATABASE_URL });
const createdSeries = new Set<string>();
const TAG = `recurrence-check-${Date.now()}`;

async function seriesRows(seriesId: string) {
	return db
		.select()
		.from(Events)
		.where(eq(Events.seriesId, seriesId))
		.orderBy(Events.originalStartTime);
}
async function getSeries(id: string) {
	const [s] = await db.select().from(EventSeries).where(eq(EventSeries.id, id)).limit(1);
	return s!;
}
const localHm = (isoStr: string) => {
	const w = utcToWall(isoStr, NY);
	return `${w.h}:${String(w.mi).padStart(2, '0')}`;
};

/** A Tuesday at 7 PM Eastern, at least `weeksOut` weeks from now. */
function tuesday7pm(weeksOut: number) {
	const t = new Date(Date.now() + weeksOut * 7 * 86_400_000);
	let w = utcToWall(t, NY);
	while (weekdayOf(w) !== 'TU') {
		const n = new Date(Date.UTC(w.y, w.mo - 1, w.d + 1));
		w = { ...w, y: n.getUTCFullYear(), mo: n.getUTCMonth() + 1, d: n.getUTCDate() };
	}
	const start = wallToUtc({ ...w, h: 19, mi: 0, s: 0 }, NY);
	return { start: start.toISOString(), end: new Date(start.getTime() + 3_600_000).toISOString() };
}

async function newSeries(title: string, rule = 'RRULE:FREQ=WEEKLY;BYDAY=TU') {
	const { start, end: endTime } = tuesday7pm(1);
	const { event } = await createEvent(db, {
		title,
		description: TAG,
		location: 'HEC 101',
		startTime: start,
		endTime,
		timeZone: NY,
		recurrence: [rule],
	});
	createdSeries.add(event!.seriesId!);
	return { first: event!, seriesId: event!.seriesId! };
}

console.log('\nRepeating events (database)\n');
try {
	// 1. create
	const { first, seriesId } = await newSeries('Recurrence Check');
	let rows = await seriesRows(seriesId);
	check('create: a year of weekly rows', rows.length >= 52 && rows.length <= 54, rows.length);
	check('create: first row is the first occurrence', rows[0]!.id === first.id && rows[0]!.originalStartTime === first.startTime);
	check('create: every row on a Tuesday at 7:00', rows.every((r) => weekdayOf(utcToWall(r.startTime, NY)) === 'TU' && localHm(r.startTime) === '19:00'));
	const total = rows.length;

	// 2. this event
	await updateEvent(db, rows[2]!.id, { title: 'Just this one' }, { scope: 'this' });
	rows = await seriesRows(seriesId);
	check('this: only that date renamed', rows.filter((r) => r.title === 'Just this one').length === 1 && rows[2]!.title === 'Just this one');
	check('this: becomes a Google exception', rows[2]!.seriesOverride === true);
	await updateEvent(db, rows[3]!.id, { roomReservationStatus: 'pending' }, { scope: 'this' });
	rows = await seriesRows(seriesId);
	check('this: a room change is not a Google exception', rows[3]!.seriesOverride === false);

	// 3. all events — a field
	await updateEvent(db, rows[4]!.id, { location: 'ENG2 102', title: 'Recurrence Check' }, { scope: 'all' });
	rows = await seriesRows(seriesId);
	check('all: location reaches every date', rows.every((r) => r.location === 'ENG2 102'));
	check('all: unchanged title leaves the exception alone', rows[2]!.title === 'Just this one');

	// 4. all events — move the time 7 → 8 PM
	const ids = rows.map((r) => r.id).join();
	const moved = new Date(Date.parse(rows[4]!.startTime) + 3_600_000).toISOString();
	const movedEnd = new Date(Date.parse(moved) + 3_600_000).toISOString();
	await updateEvent(db, rows[4]!.id, { startTime: moved, endTime: movedEnd }, { scope: 'all' });
	rows = await seriesRows(seriesId);
	check('all + new time: upcoming dates move to 8:00', rows.every((r) => localHm(r.startTime) === '20:00'), rows.map((r) => localHm(r.startTime)).slice(0, 6));
	check('all + new time: same rows kept (ids / numbers / URLs)', rows.map((r) => r.id).join() === ids);
	check('all + new time: exceptions reset, like Google', rows.every((r) => !r.seriesOverride));
	check('all + new time: series start moved too', localHm((await getSeries(seriesId)).startTime) === '20:00');

	// 5. delete this → restore
	const second = rows[1]!;
	await deleteEvent(db, second.id, { scope: 'this' });
	let s = await getSeries(seriesId);
	check('delete this: archived + EXDATE added', s.recurrence.some((l) => l.startsWith('EXDATE')) && (await seriesRows(seriesId))[1]!.active === false);
	check('delete this: expansion skips the date', !expandOccurrences(s, Date.parse(second.originalStartTime!) - 1000, Date.parse(second.originalStartTime!) + 1000).length);
	await restoreEvent(db, second.id);
	s = await getSeries(seriesId);
	rows = await seriesRows(seriesId);
	check('restore: back in the series, EXDATE gone', rows[1]!.active && rows[1]!.seriesId === seriesId && !s.recurrence.some((l) => l.startsWith('EXDATE')));

	// 6. this and following — split at the 10th
	const tenth = rows[9]!;
	await updateEvent(db, tenth.id, { title: 'Second half' }, { scope: 'following' });
	s = await getSeries(seriesId);
	const [movedRow] = await db.select().from(Events).where(eq(Events.id, tenth.id));
	const newSeriesId = movedRow!.seriesId!;
	createdSeries.add(newSeriesId);
	const before = await seriesRows(seriesId);
	const after = await seriesRows(newSeriesId);
	check('following: old series now ends (UNTIL)', /UNTIL=/u.test(s.recurrence[0]!), s.recurrence);
	check('following: 9 dates stay, the rest move to a new series', before.length === 9 && after.length === total - 9, [before.length, after.length]);
	check('following: new title only from the split on', after.every((r) => r.title === 'Second half') && before.every((r) => r.title !== 'Second half'));
	check('following: old series expands to exactly its 9 dates', expandOccurrences(s, 0, Date.now() + 800 * 86_400_000).length === 9);

	// 7. all — change the rule weekly → every 2 weeks (on the new series)
	await updateEvent(db, after[0]!.id, { recurrence: ['RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU'] }, { scope: 'all' });
	const biweekly = await seriesRows(newSeriesId);
	check('new rule: about half as many dates', Math.abs(biweekly.length - Math.ceil(after.length / 2)) <= 1, [after.length, biweekly.length]);
	check('new rule: rows reused, not recreated', biweekly.every((r) => after.some((a) => a.id === r.id)));
	check('new rule: summary text', describeSeries(await getSeries(newSeriesId)) === 'Every 2 weeks on Tuesday', describeSeries(await getSeries(newSeriesId)));

	// 8. delete this and following (on the new series' 3rd date)
	const third = biweekly[2]!;
	await deleteEvent(db, third.id, { scope: 'following' });
	const left = await seriesRows(newSeriesId);
	check('delete following: later dates gone, this one archived', left.length === 3 && left[2]!.id === third.id && !left[2]!.active, left.length);

	// 9. feed view: one upcoming date per series
	const feed = nextOccurrenceOnly(await listActiveEvents(db)).filter((e) => e.seriesId === seriesId);
	check('feed: only the next date of a series', feed.filter((e) => Date.parse(e.startTime) > Date.now()).length === 1, feed.length);

	// 10. top-up: pretend only two months were made
	const { seriesId: topId } = await newSeries('Recurrence Top-up');
	const full = (await seriesRows(topId)).length;
	const cut = new Date(Date.now() + 60 * 86_400_000).toISOString();
	const extra = (await seriesRows(topId)).filter((r) => r.originalStartTime! > cut).map((r) => r.id);
	await db.delete(Events).where(inArray(Events.id, extra));
	await db.update(EventSeries).set({ materializedUntil: cut }).where(eq(EventSeries.id, topId));
	await extendRecurringSeries(db);
	const again = await seriesRows(topId);
	check('top-up: occurrences recreated to a year out', again.length === full, [full, again.length]);
	check('top-up: no duplicate dates', new Set(again.map((r) => r.originalStartTime)).size === again.length);
	check('top-up: a second run adds nothing', (await extendRecurringSeries(db)) === 0);

	// 11. "Does not repeat" for all events
	const topRows = await seriesRows(topId);
	await updateEvent(db, topRows[1]!.id, { recurrence: null }, { scope: 'all' });
	const [single] = await db.select().from(Events).where(eq(Events.id, topRows[1]!.id));
	const stillThere = await db
		.select({ id: Events.id })
		.from(Events)
		.where(and(inArray(Events.id, topRows.map((r) => r.id)), eq(Events.active, true)));
	check('stop repeating: the edited date becomes a one-off', single!.seriesId === null && single!.active);
	check('stop repeating: the other upcoming dates are gone', stillThere.length === 1, stillThere.length);
	check('stop repeating: series marked inactive', (await getSeries(topId)).active === false);

	// 12. bad rule is refused
	let refused = false;
	try {
		await createEvent(db, { title: 'bad', description: TAG, location: 'x', startTime: tuesday7pm(1).start, recurrence: ['FREQ=SOMETIMES'] });
	} catch {
		refused = true;
	}
	check('an invalid rule is refused', refused);
} finally {
	// Clean up everything this run made.
	const ids = [...createdSeries];
	if (ids.length) {
		await db.delete(Events).where(inArray(Events.seriesId, ids));
		await db.delete(Events).where(eq(Events.description, TAG));
		await db.delete(EventSeries).where(inArray(EventSeries.id, ids));
	}
	await end();
}

console.log(failures ? `\n${failures} check(s) failed.\n` : '\nAll repeating-event checks passed.\n');
process.exit(failures ? 1 : 0);
