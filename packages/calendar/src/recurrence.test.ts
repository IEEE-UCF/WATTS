// Focused tests for the recurrence layer: DST, month-end, all-day events, and series
// splitting / moving. Run: pnpm --filter @watts/calendar test
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	describeRecurrence,
	exdateLine,
	expandOccurrences,
	googleInstanceId,
	matchPreset,
	moveSeries,
	presetRule,
	recurrenceError,
	repeatPresets,
	ruleLine,
	RRule,
	sameRule,
	splitRecurrence,
	untilForDate,
	type SeriesTiming,
} from './recurrence';

const NY = 'America/New_York';
const FAR = Date.parse('2030-01-01');
const local = (isos: string[]) =>
	isos.map((i) =>
		new Date(i).toLocaleString('en-US', {
			timeZone: NY,
			month: 'short',
			day: 'numeric',
			hour: 'numeric',
			minute: '2-digit',
		}),
	);
const series = (recurrence: string[], startTime: string, allDay = false): SeriesTiming => ({
	recurrence,
	startTime,
	timeZone: NY,
	allDay,
});

describe('DST', () => {
	it('keeps a weekly 7 PM event at 7 PM across the November change', () => {
		const s = series(['RRULE:FREQ=WEEKLY;BYDAY=TU'], '2026-10-20T23:00:00Z'); // 7 PM EDT
		assert.deepEqual(local(expandOccurrences(s, 0, Date.parse('2026-11-12'))), [
			'Oct 20, 7:00 PM',
			'Oct 27, 7:00 PM',
			'Nov 3, 7:00 PM',
			'Nov 10, 7:00 PM',
		]);
	});

	it('keeps 6 PM across the March change (the UTC hour shifts instead)', () => {
		const s = series(['RRULE:FREQ=WEEKLY;BYDAY=TH;COUNT=3'], '2027-03-04T23:00:00Z'); // 6 PM EST
		assert.deepEqual(expandOccurrences(s, 0, FAR), [
			'2027-03-04T23:00:00.000Z',
			'2027-03-11T23:00:00.000Z',
			'2027-03-18T22:00:00.000Z', // 6 PM EDT
		]);
	});

	it('honours a Google-style EXDATE written in local time', () => {
		const ex = exdateLine('2027-03-18T22:00:00Z', { allDay: false, timeZone: NY });
		assert.equal(ex, 'EXDATE;TZID=America/New_York:20270318T180000');
		const s = series(['RRULE:FREQ=WEEKLY;BYDAY=TH;COUNT=3', ex], '2027-03-04T23:00:00Z');
		assert.equal(expandOccurrences(s, 0, FAR).length, 2);
	});

	it('includes the whole last day of "ends on"', () => {
		const until = untilForDate({ y: 2026, mo: 11, d: 3 }, { allDay: false, timeZone: NY });
		const line = ruleLine({ freq: RRule.WEEKLY, byweekday: [RRule.TU], until }, { allDay: false });
		assert.equal(line, 'RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261104T045959Z');
		const s = series([line], '2026-10-20T23:00:00Z');
		assert.equal(expandOccurrences(s, 0, FAR).length, 3);
		assert.equal(describeRecurrence(s), 'Every week on Tuesday until November 3, 2026');
	});
});

describe('month-end', () => {
	it('skips months without a 31st (RFC 5545, as Google does)', () => {
		const s = series(['RRULE:FREQ=MONTHLY;BYMONTHDAY=31;COUNT=3'], '2027-01-31T23:00:00Z');
		assert.deepEqual(local(expandOccurrences(s, 0, FAR)), ['Jan 31, 6:00 PM', 'Mar 31, 6:00 PM', 'May 31, 6:00 PM']);
	});

	it('offers "last Thursday" for a date in the last week and expands it', () => {
		const start = { y: 2027, mo: 1, d: 28 };
		assert.equal(repeatPresets(start)[3]!.label, 'Monthly on the last Thursday');
		const rule = presetRule('monthly', start)!;
		assert.equal(rule, 'RRULE:FREQ=MONTHLY;BYDAY=-1TH');
		const s = series([rule], '2027-01-28T23:00:00Z');
		assert.deepEqual(local(expandOccurrences(s, 0, Date.parse('2027-05-01'))), [
			'Jan 28, 6:00 PM',
			'Feb 25, 6:00 PM',
			'Mar 25, 6:00 PM',
			'Apr 29, 6:00 PM',
		]);
	});
});

describe('all-day events', () => {
	const veterans = series(['RRULE:FREQ=YEARLY'], '2026-11-11T00:00:00Z', true);

	it('stay on their date (UTC midnights)', () => {
		assert.deepEqual(expandOccurrences(veterans, 0, Date.parse('2028-12-31')), [
			'2026-11-11T00:00:00.000Z',
			'2027-11-11T00:00:00.000Z',
			'2028-11-11T00:00:00.000Z',
		]);
	});

	it('take a VALUE=DATE EXDATE', () => {
		const ex = exdateLine('2027-11-11T00:00:00Z', veterans);
		assert.equal(ex, 'EXDATE;VALUE=DATE:20271111');
		const s = { ...veterans, recurrence: [...veterans.recurrence, ex] };
		assert.equal(expandOccurrences(s, 0, Date.parse('2028-12-31')).length, 2);
	});

	it('split with a bare-date UNTIL', () => {
		const { before } = splitRecurrence(veterans, '2028-11-11T00:00:00Z');
		assert.equal(before[0], 'RRULE:FREQ=YEARLY;UNTIL=20281110');
		assert.equal(expandOccurrences({ ...veterans, recurrence: before }, 0, FAR).length, 2);
	});
});

describe('series splitting and moving', () => {
	const weekly = series(['RRULE:FREQ=WEEKLY;BYDAY=TH;COUNT=10'], '2027-01-14T23:00:00Z');
	const dates = expandOccurrences(weekly, 0, FAR);

	it('splits at a date: before ends the day before, after carries the remaining COUNT', () => {
		const slot = dates[3]!;
		const { before, after } = splitRecurrence(weekly, slot);
		assert.deepEqual(expandOccurrences({ ...weekly, recurrence: before }, 0, FAR), dates.slice(0, 3));
		const later = { ...weekly, recurrence: after, startTime: slot };
		assert.deepEqual(expandOccurrences(later, 0, FAR), dates.slice(3));
	});

	it('sends each EXDATE to the side it falls on', () => {
		const withEx = {
			...weekly,
			recurrence: [...weekly.recurrence, exdateLine(dates[1]!, weekly), exdateLine(dates[6]!, weekly)],
		};
		const { before, after } = splitRecurrence(withEx, dates[3]!);
		assert.equal(before.filter((l) => l.startsWith('EXDATE')).length, 1);
		assert.equal(after.filter((l) => l.startsWith('EXDATE')).length, 1);
		// COUNT includes deleted dates: 10 total, 3 before the split, 7 after (one deleted).
		const later = { ...weekly, recurrence: after, startTime: dates[3]! };
		assert.equal(expandOccurrences(later, 0, FAR).length, 6);
	});

	it('moves a series to a new time of day, taking deleted dates with it', () => {
		const withEx = { ...weekly, recurrence: [...weekly.recurrence, exdateLine(dates[2]!, weekly)] };
		const moved = moveSeries(withEx, dates[4]!, {
			start: new Date(Date.parse(dates[4]!) + 3_600_000).toISOString(),
			timeZone: NY,
			allDay: false,
		});
		const out = expandOccurrences({ ...withEx, ...moved }, 0, FAR);
		assert.equal(out.length, 9);
		assert.ok(local(out).every((d) => d.endsWith('7:00 PM')));
	});
});

describe('Google instance ids', () => {
	it('names an instance by its original start: UTC time, or the date when all-day', () => {
		assert.equal(googleInstanceId('abc123', '2027-02-04 23:00:00+00', false), 'abc123_20270204T230000Z');
		assert.equal(googleInstanceId('abc123', '2027-11-11T00:00:00Z', true), 'abc123_20271111');
	});
});

describe('validation and matching', () => {
	it('refuses unusable rules', () => {
		assert.ok(recurrenceError(['RRULE:FREQ=SOMETIMES']));
		assert.ok(recurrenceError(['RRULE:FREQ=WEEKLY', 'RRULE:FREQ=DAILY']));
		assert.equal(recurrenceError(['RRULE:FREQ=WEEKLY;BYDAY=TU']), null);
	});

	it('compares rules regardless of part order, and maps them back to presets', () => {
		assert.ok(sameRule('RRULE:BYDAY=TU;FREQ=WEEKLY', 'RRULE:FREQ=WEEKLY;BYDAY=TU'));
		assert.equal(matchPreset('RRULE:BYDAY=TU;FREQ=WEEKLY', { y: 2026, mo: 10, d: 27 }), 'weekly');
		assert.equal(matchPreset('RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU', { y: 2026, mo: 10, d: 27 }), 'custom');
	});
});
