/**
 * Checks for repeating events (@watts/core/event-series + @watts/calendar/recurrence):
 * rule expansion (DST, nth weekday, EXDATE, UNTIL, COUNT), the repeat dropdown's
 * presets and summary text, then the series lifecycle against a real database —
 * create, edit (applies to upcoming dates), move the time, change the rule, delete
 * and restore a date, top-up, and "Does not repeat". Google is not configured here,
 * so the calendar client is the no-op one.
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
import { createEvent, deleteEvent, restoreEvent, updateEvent } from '@watts/core/events';
import { describeSeries, expandOccurrences, extendRecurringSeries } from '@watts/core/event-series';
import {
	describeRule,
	exdateLine,
	matchPreset,
	presetRule,
	repeatPresets,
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
	// Every Tuesday from the first date to a year from today.
	const expected = Math.floor((Date.now() + 365 * 86_400_000 - Date.parse(first.startTime)) / (7 * 86_400_000)) + 1;
	check('create: a year of weekly dates', Math.abs(rows.length - expected) <= 1, { got: rows.length, expected });
	check('create: the created event is the first date', rows[0]!.id === first.id && rows[0]!.originalStartTime === first.startTime);
	check('create: no date created twice', new Set(rows.map((r) => r.originalStartTime)).size === rows.length, rows.length);
	check('create: every date a Tuesday at 7:00', rows.every((r) => weekdayOf(utcToWall(r.startTime, NY)) === 'TU' && localHm(r.startTime) === '19:00'));
	const total = rows.length;

	// 2. edit a field on the 3rd date → that date and every upcoming one
	await updateEvent(db, rows[2]!.id, { location: 'ENG2 102' });
	rows = await seriesRows(seriesId);
	check('edit: location reaches every upcoming date', rows.every((r) => r.location === 'ENG2 102'));
	check('edit: titles untouched', rows.every((r) => r.title === 'Recurrence Check'));
	await updateEvent(db, rows[3]!.id, { roomReservationStatus: 'pending' });
	check('edit: a room reservation stays on its own date', rows.length === (await seriesRows(seriesId)).length);

	// 3. move the time 7 → 8 PM from the 5th date
	const ids = rows.map((r) => r.id).join();
	const moved = new Date(Date.parse(rows[4]!.startTime) + 3_600_000).toISOString();
	await updateEvent(db, rows[4]!.id, { startTime: moved, endTime: new Date(Date.parse(moved) + 3_600_000).toISOString() });
	rows = await seriesRows(seriesId);
	check('new time: every date moves to 8:00', rows.every((r) => localHm(r.startTime) === '20:00'), rows.map((r) => localHm(r.startTime)).slice(0, 6));
	check('new time: same rows kept (ids / numbers / URLs)', rows.map((r) => r.id).join() === ids);
	check('new time: series start moved too', localHm((await getSeries(seriesId)).startTime) === '20:00');

	// 4. delete one date → restore it
	const second = rows[1]!;
	await deleteEvent(db, second.id);
	let s = await getSeries(seriesId);
	check('delete date: archived + skipped in the rule', s.recurrence.some((l) => l.startsWith('EXDATE')) && (await seriesRows(seriesId))[1]!.active === false);
	check('delete date: the rest of the series stays', (await seriesRows(seriesId)).filter((r) => r.active).length === total - 1);
	await restoreEvent(db, second.id);
	s = await getSeries(seriesId);
	rows = await seriesRows(seriesId);
	check('restore: back in the series, skip removed', rows[1]!.active && rows[1]!.seriesId === seriesId && !s.recurrence.some((l) => l.startsWith('EXDATE')));

	// 5. a deleted date stays deleted when the time moves
	await deleteEvent(db, rows[6]!.id);
	const back = new Date(Date.parse(rows[4]!.startTime) - 3_600_000).toISOString();
	await updateEvent(db, rows[4]!.id, { startTime: back, endTime: new Date(Date.parse(back) + 3_600_000).toISOString() });
	s = await getSeries(seriesId);
	const active = (await seriesRows(seriesId)).filter((r) => r.active);
	check('moved again: deleted date still skipped', active.length === total - 1 && active.every((r) => localHm(r.startTime) === '19:00'), active.length);

	// 6. change the rule to every 2 weeks
	const before = active.length;
	await updateEvent(db, active[0]!.id, { recurrence: ['RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU'] });
	const biweekly = (await seriesRows(seriesId)).filter((r) => r.active);
	check('new rule: about half as many dates', Math.abs(biweekly.length - Math.ceil(total / 2)) <= 1, [before, biweekly.length]);
	check('new rule: rows reused, not recreated', biweekly.every((r) => active.some((a) => a.id === r.id)));
	check('new rule: summary text', describeSeries(await getSeries(seriesId)) === 'Every 2 weeks on Tuesday', describeSeries(await getSeries(seriesId)));

	// 7. top-up: pretend only two months were made
	const { seriesId: topId } = await newSeries('Recurrence Top-up');
	const full = (await seriesRows(topId)).length;
	const cut = new Date(Date.now() + 60 * 86_400_000).toISOString();
	const extra = (await seriesRows(topId)).filter((r) => r.originalStartTime! > cut).map((r) => r.id);
	await db.delete(Events).where(inArray(Events.id, extra));
	await db.update(EventSeries).set({ materializedUntil: cut }).where(eq(EventSeries.id, topId));
	await extendRecurringSeries(db);
	const again = await seriesRows(topId);
	check('top-up: dates recreated to a year out', again.length === full, [full, again.length]);
	check('top-up: no duplicate dates', new Set(again.map((r) => r.originalStartTime)).size === again.length);
	check('top-up: a second run adds nothing', (await extendRecurringSeries(db)) === 0);

	// 8. "Does not repeat"
	const topRows = await seriesRows(topId);
	await updateEvent(db, topRows[1]!.id, { recurrence: null });
	const [single] = await db.select().from(Events).where(eq(Events.id, topRows[1]!.id));
	const stillThere = await db
		.select({ id: Events.id })
		.from(Events)
		.where(and(inArray(Events.id, topRows.map((r) => r.id)), eq(Events.active, true)));
	check('stop repeating: the edited date becomes a one-off', single!.seriesId === null && single!.active);
	check('stop repeating: the other upcoming dates are gone', stillThere.length === 1, stillThere.length);
	check('stop repeating: series marked inactive', (await getSeries(topId)).active === false);

	// 9. one-off → repeating via edit
	const { event: oneOff } = await createEvent(db, { title: 'Later repeating', description: TAG, location: 'x', startTime: tuesday7pm(2).start, timeZone: NY });
	await updateEvent(db, oneOff!.id, { recurrence: ['RRULE:FREQ=WEEKLY;COUNT=4'] });
	const [nowSeries] = await db.select().from(Events).where(eq(Events.id, oneOff!.id));
	createdSeries.add(nowSeries!.seriesId!);
	check('edit a one-off to repeat: 4 dates', (await seriesRows(nowSeries!.seriesId!)).length === 4);

	// 10. bad rule is refused before anything is saved
	let refused = false;
	try {
		await createEvent(db, { title: 'bad', description: TAG, location: 'x', startTime: tuesday7pm(1).start, recurrence: ['FREQ=SOMETIMES'] });
	} catch {
		refused = true;
	}
	const bad = await db.select({ id: Events.id }).from(Events).where(and(eq(Events.title, 'bad'), eq(Events.description, TAG)));
	check('an invalid rule is refused, nothing saved', refused && bad.length === 0);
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
