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
const active = async (id: string) => (await seriesRows(id)).filter((r) => r.active);
const seriesOf = async (eventId: string) => (await db.select().from(Events).where(eq(Events.id, eventId)))[0]!.seriesId;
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

	// 2. this date only — a change Google shows: the date becomes its own event
	const third = rows[2]!;
	await updateEvent(db, third.id, { location: 'Off-site: Lockheed visit' }, { scope: 'this' });
	let s = await getSeries(seriesId);
	rows = await seriesRows(seriesId);
	const [thirdNow] = await db.select().from(Events).where(eq(Events.id, third.id));
	check('this date: becomes a one-off with the new place', thirdNow!.seriesId === null && thirdNow!.location === 'Off-site: Lockheed visit' && thirdNow!.active);
	check('this date: its slot is skipped on the series', s.recurrence.some((l) => l.startsWith('EXDATE')) && rows.length === total - 1);
	check('this date: other dates untouched', rows.every((r) => r.location === 'HEC 101'));

	// 3. this date only — a change Google doesn't show: stays in the series
	await updateEvent(db, rows[3]!.id, { hidden: true }, { scope: 'this' });
	rows = await seriesRows(seriesId);
	check('this date (hidden): stays in the series, only it is hidden', rows.length === total - 1 && rows.filter((r) => r.hidden).length === 1);

	// 4. this date and following — a field: the series splits at that date
	const sixth = rows[5]!;
	await updateEvent(db, sixth.id, { title: 'Second half' }, { scope: 'following' });
	const laterId = (await seriesOf(sixth.id))!;
	createdSeries.add(laterId);
	s = await getSeries(seriesId);
	const before = await seriesRows(seriesId);
	const after = await seriesRows(laterId);
	check('following: the series splits (old one ends the day before)', laterId !== seriesId && /UNTIL=/u.test(s.recurrence[0]!), s.recurrence);
	check('following: earlier dates keep their title', before.length === 5 && before.every((r) => r.title === 'Recurrence Check'), before.length);
	check('following: this date and later get the new title', after.length === total - 1 - 5 && after.every((r) => r.title === 'Second half'), after.length);
	check('following: old series expands to its own dates only', expandOccurrences(s, 0, Date.now() + 800 * 86_400_000).length === 5);

	// 5. this date and following — a new time, from the 4th date of the later part
	const ids = after.map((r) => r.id).join();
	const pivot = after[3]!;
	const moved = new Date(Date.parse(pivot.startTime) + 3_600_000).toISOString();
	await updateEvent(db, pivot.id, { startTime: moved, endTime: new Date(Date.parse(moved) + 3_600_000).toISOString() }, { scope: 'following' });
	const lastId = (await seriesOf(pivot.id))!;
	createdSeries.add(lastId);
	const keep = await seriesRows(laterId);
	const shifted = await seriesRows(lastId);
	check('following + new time: dates before it stay at 7:00', keep.length === 3 && keep.every((r) => localHm(r.startTime) === '19:00'), keep.map((r) => localHm(r.startTime)));
	check('following + new time: it and later move to 8:00', shifted.every((r) => localHm(r.startTime) === '20:00'), shifted.map((r) => localHm(r.startTime)).slice(0, 4));
	check('following + new time: same rows kept (ids / numbers / URLs)', [...keep, ...shifted].map((r) => r.id).join() === ids);

	// 6. this date and following on a series' FIRST date: the whole series changes, no split
	await updateEvent(db, shifted[0]!.id, { location: 'ENG2 102' }, { scope: 'following' });
	check('first date + following: whole series, no new series', (await seriesOf(shifted[0]!.id)) === lastId && (await seriesRows(lastId)).every((r) => r.location === 'ENG2 102'));

	// 7. delete one date → restore it
	const del = shifted[1]!;
	await deleteEvent(db, del.id);
	s = await getSeries(lastId);
	check('delete date: archived + skipped in the rule', s.recurrence.some((l) => l.startsWith('EXDATE')) && (await active(lastId)).length === shifted.length - 1);
	await restoreEvent(db, del.id);
	s = await getSeries(lastId);
	check('restore: back in the series, skip removed', (await active(lastId)).length === shifted.length && !s.recurrence.some((l) => l.startsWith('EXDATE')));

	// 8. a new rule needs "following"
	let refusedThis = false;
	try {
		await updateEvent(db, shifted[2]!.id, { recurrence: ['RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU'] }, { scope: 'this' });
	} catch {
		refusedThis = true;
	}
	check('new rule with "this date only" is refused', refusedThis);
	const n = (await active(lastId)).length;
	await updateEvent(db, shifted[0]!.id, { recurrence: ['RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU'] }, { scope: 'following' });
	const biweekly = await active(lastId);
	check('new rule: about half as many dates, rows reused', Math.abs(biweekly.length - Math.ceil(n / 2)) <= 1 && biweekly.every((r) => shifted.some((x) => x.id === r.id)), [n, biweekly.length]);
	check('new rule: summary text', describeSeries(await getSeries(lastId)) === 'Every 2 weeks on Tuesday', describeSeries(await getSeries(lastId)));

	// 9. top-up: pretend only two months were made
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

	// 10. "Does not repeat" from a middle date, then from a first date
	const topRows = await seriesRows(topId);
	await updateEvent(db, topRows[2]!.id, { recurrence: null }, { scope: 'following' });
	const [single] = await db.select().from(Events).where(eq(Events.id, topRows[2]!.id));
	check('stop from a date: it becomes a one-off', single!.seriesId === null && single!.active);
	check('stop from a date: earlier dates stay, later ones go', (await active(topId)).length === 2, (await active(topId)).length);
	await updateEvent(db, topRows[0]!.id, { recurrence: null }, { scope: 'following' });
	check('stop from the first date: series off', (await getSeries(topId)).active === false && (await active(topId)).length === 0);

	// 11. one-off → repeating via edit
	const { event: oneOff } = await createEvent(db, { title: 'Later repeating', description: TAG, location: 'x', startTime: tuesday7pm(2).start, timeZone: NY });
	await updateEvent(db, oneOff!.id, { recurrence: ['RRULE:FREQ=WEEKLY;COUNT=4'] });
	const madeId = (await seriesOf(oneOff!.id))!;
	createdSeries.add(madeId);
	check('edit a one-off to repeat: 4 dates', (await seriesRows(madeId)).length === 4);

	// 12. bad rule is refused before anything is saved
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
		await db.delete(Events).where(eq(Events.title, 'Second half'));
		await db.delete(EventSeries).where(inArray(EventSeries.id, ids));
	}
	await end();
}

console.log(failures ? `\n${failures} check(s) failed.\n` : '\nAll repeating-event checks passed.\n');
process.exit(failures ? 1 : 0);
