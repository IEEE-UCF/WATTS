// Repeating events: one source of truth for recurrence.
//
// A series is stored as Google Calendar's own `recurrence[]` (RFC 5545 RRULE plus an
// EXDATE per deleted date) — that array is the only persisted representation, and it
// goes to Google unchanged. Everything that interprets it — parsing, validation,
// expansion, COUNT / UNTIL / EXDATE — is the `rrule` library (RRuleSet). Time-zone
// and wall-clock maths is Luxon. This file is a thin layer over the two:
//
//   • rrule runs on "floating" dates (UTC fields = the event's local wall time), its
//     documented way to stay DST-safe: "7 PM every Tuesday" stays 7 PM all year.
//     Luxon converts between real instants and floating dates.
//   • Google writes EXDATE as local wall time (EXDATE;TZID=…:20270318T180000), which
//     rrulestr reads as a floating date — the same convention, no extra parsing.
//   • UNTIL is an absolute instant, so it is re-expressed in local wall time too.
//
// WATTS-specific code here is only the repeat dropdown's preset labels. Pure and
// browser-safe: used by @watts/core (materialising rows) and the admin form.

import * as rrulePkg from 'rrule';
import { DateTime } from 'luxon';

// rrule ships ESM (Next bundles it) and a UMD build (what Node loads for the bot,
// where only a default export exists) — take the exports from whichever we got.
const rr = ((rrulePkg as { default?: typeof rrulePkg }).default ?? rrulePkg) as typeof rrulePkg;
export const { RRule, RRuleSet, rrulestr } = rr;
export type RRuleOptions = rrulePkg.Options;

/** Most dates a series ever expands to at once. */
export const MAX_OCCURRENCES = 730;

/** The fields of a series the recurrence needs (event_series row, or a draft). */
export interface SeriesTiming {
	recurrence: readonly string[];
	/** First date's start (DTSTART), any ISO / Postgres timestamp string. */
	startTime: string;
	timeZone: string;
	allDay: boolean;
}

/** A calendar date, month 1–12. */
export interface DateParts {
	y: number;
	mo: number;
	d: number;
}

const FREQS = new Set<number>([rr.RRule.DAILY, rr.RRule.WEEKLY, rr.RRule.MONTHLY, rr.RRule.YEARLY]);

/** All-day events are stored as UTC midnights, so their wall clock is UTC. */
const zoneOf = (s: { allDay: boolean; timeZone: string }) => (s.allDay ? 'UTC' : s.timeZone);
const instant = (t: string | number | Date) => new Date(t);

/** Real instant → floating date (UTC fields = wall time in `zone`). */
function toFloating(t: string | number | Date, zone: string): Date {
	const w = DateTime.fromJSDate(instant(t), { zone });
	return new Date(Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second));
}

/** Floating date → real instant in `zone` (Luxon resolves DST gaps / overlaps). */
function fromFloating(d: Date, zone: string): Date {
	return DateTime.fromObject(
		{
			year: d.getUTCFullYear(),
			month: d.getUTCMonth() + 1,
			day: d.getUTCDate(),
			hour: d.getUTCHours(),
			minute: d.getUTCMinutes(),
			second: d.getUTCSeconds(),
		},
		{ zone },
	).toJSDate();
}

/** The RRULE line of a recurrence array, or null. */
export function rruleLine(recurrence: readonly string[] | null | undefined): string | null {
	return recurrence?.find((l) => /^RRULE:/iu.test(l.trim()))?.trim() ?? null;
}

/** rrule's options for an RRULE line (no DTSTART). */
export function ruleOptions(line: string): Partial<RRuleOptions> {
	return rr.RRule.parseString(line.trim().replace(/^RRULE:/iu, ''));
}

/**
 * Options → an RRULE line for `recurrence[]`. `until` is a real instant; for an
 * all-day series it's written as a bare date, as RFC 5545 requires for DATE starts.
 */
export function ruleLine(options: Partial<RRuleOptions>, opts: { allDay: boolean }): string {
	const { dtstart: _d, tzid: _t, ...rest } = options;
	void _d;
	void _t;
	const line = `RRULE:${rr.RRule.optionsToString(rest).replace(/^RRULE:/u, '')}`;
	return opts.allDay ? line.replace(/UNTIL=(\d{8})T\d{6}Z/u, 'UNTIL=$1') : line;
}

/** Why a recurrence can't be used, or null when it's fine. */
export function recurrenceError(recurrence: readonly string[]): string | null {
	const rules = recurrence.filter((l) => /^RRULE:/iu.test(l.trim()));
	if (rules.length !== 1) return 'Expected exactly one RRULE line';
	try {
		const options = ruleOptions(rules[0]!);
		if (options.freq === undefined || !FREQS.has(options.freq)) return 'Repeat rule is not valid';
		rr.rrulestr(recurrence.join('\n'), { forceset: true });
		return null;
	} catch {
		return 'Repeat rule is not valid';
	}
}

/** The series as an rrule RRuleSet on floating dates. */
function toRuleSet(s: SeriesTiming): rrulePkg.RRuleSet {
	const zone = zoneOf(s);
	const dtstart = toFloating(s.startTime, zone);
	const parsed = rr.rrulestr(s.recurrence.join('\n'), { forceset: true, dtstart }) as rrulePkg.RRuleSet;
	const set = new rr.RRuleSet();
	for (const rule of parsed.rrules()) {
		const o = { ...rule.origOptions, dtstart };
		if (o.until) o.until = toFloating(o.until, zone);
		set.rrule(new rr.RRule(o));
	}
	for (const d of parsed.rdates()) set.rdate(d);
	for (const d of parsed.exdates()) set.exdate(d);
	return set;
}

/** Start times (UTC ISO) of a series' dates between two instants, inclusive. */
export function expandOccurrences(s: SeriesTiming, fromMs: number, toMs: number): string[] {
	if (toMs < fromMs || recurrenceError(s.recurrence)) return [];
	const zone = zoneOf(s);
	const out: string[] = [];
	toRuleSet(s).between(toFloating(fromMs, zone), toFloating(toMs, zone), true, (d) => {
		out.push(fromFloating(d, zone).toISOString());
		return out.length < MAX_OCCURRENCES;
	});
	return out;
}

/** Same rule (EXDATEs and part order ignored); null = does not repeat. */
export function sameRule(a: string | null | undefined, b: string | null | undefined): boolean {
	if (!a || !b) return !a && !b;
	const fixed = new Date(Date.UTC(2000, 0, 1));
	const canon = (line: string) => JSON.stringify(new rr.RRule({ ...ruleOptions(line), dtstart: fixed }).options);
	try {
		return canon(a) === canon(b);
	} catch {
		return false;
	}
}

/** rrule's English summary, e.g. "Every week on Thursday until April 29, 2027". */
export function describeRecurrence(s: SeriesTiming): string | null {
	const line = rruleLine(s.recurrence);
	if (!line || recurrenceError(s.recurrence)) return null;
	const zone = zoneOf(s);
	const o = { ...ruleOptions(line), dtstart: toFloating(s.startTime, zone) };
	if (o.until) o.until = toFloating(o.until, zone);
	const text = new rr.RRule(o).toText();
	return text.charAt(0).toUpperCase() + text.slice(1);
}

// ─────────────────────────── writing lines ───────────────────────────

/** Google-style EXDATE line for one deleted date (local wall time, like Google writes it). */
export function exdateLine(start: string | Date, s: { allDay: boolean; timeZone: string }): string {
	if (s.allDay) return `EXDATE;VALUE=DATE:${DateTime.fromJSDate(instant(start), { zone: 'UTC' }).toFormat('yyyyLLdd')}`;
	const local = DateTime.fromJSDate(instant(start), { zone: s.timeZone }).toFormat("yyyyLLdd'T'HHmmss");
	return `EXDATE;TZID=${s.timeZone}:${local}`;
}

/** The deleted dates of a series, as real instants (ms). */
function exdates(s: SeriesTiming): number[] {
	return toRuleSet(s)
		.exdates()
		.map((d) => fromFloating(d, zoneOf(s)).getTime());
}

/** The instant "ends on <date>" means: the end of that local day (an all-day series: that date). */
export function untilForDate(date: DateParts, s: { allDay: boolean; timeZone: string }): Date {
	const zone = s.allDay ? 'UTC' : s.timeZone;
	const end = s.allDay ? {} : { hour: 23, minute: 59, second: 59 };
	return DateTime.fromObject({ year: date.y, month: date.mo, day: date.d, ...end }, { zone }).toJSDate();
}

/** The local date an UNTIL means, for the "ends on" picker. */
export function untilDate(until: Date, s: { allDay: boolean; timeZone: string }): DateParts {
	const w = DateTime.fromJSDate(until, { zone: zoneOf(s) });
	return { y: w.year, mo: w.month, d: w.day };
}

/**
 * Google's id for one instance of a recurring event: "<masterId>_<original start>",
 * the start in UTC (20270204T230000Z), or the date for an all-day series (20270204).
 */
export function googleInstanceId(masterId: string, originalStart: string | Date, allDay: boolean): string {
	const t = DateTime.fromJSDate(instant(originalStart), { zone: 'UTC' });
	return `${masterId}_${t.toFormat(allDay ? 'yyyyLLdd' : "yyyyLLdd'T'HHmmss'Z'")}`;
}

// ─────────────────────────── edits ───────────────────────────

/**
 * "This date and following": split a series at one of its dates (Google's approach).
 * `before` ends the day before `slot` (a COUNT becomes an UNTIL); `after` starts at
 * `slot` with the remaining COUNT. EXDATEs go to whichever side they fall on.
 */
export function splitRecurrence(s: SeriesTiming, slot: string): { before: string[]; after: string[] } {
	const line = rruleLine(s.recurrence)!;
	const options = ruleOptions(line);
	const at = instant(slot).getTime();
	const cut = s.allDay ? untilForDate(previousDay(slot), s) : new Date(at - 1000);
	const before = ruleLine({ ...options, count: undefined, until: cut }, s);
	let after = line;
	if (options.count) {
		// COUNT includes deleted dates, so count with the rule alone.
		const used = expandOccurrences({ ...s, recurrence: [line] }, instant(s.startTime).getTime(), at - 1).length;
		after = ruleLine({ ...options, count: Math.max(1, options.count - used) }, s);
	}
	const ex = exdates(s);
	return {
		before: [before, ...ex.filter((t) => t < at).map((t) => exdateLine(new Date(t), s))],
		after: [after, ...ex.filter((t) => t >= at).map((t) => exdateLine(new Date(t), s))],
	};
}

function previousDay(slot: string): DateParts {
	const d = DateTime.fromJSDate(instant(slot), { zone: 'UTC' }).minus({ days: 1 });
	return { y: d.year, mo: d.month, d: d.day };
}

/**
 * Move a series because one of its dates (`slot`) moved to `newStart`: the first date
 * shifts by the same number of days, at the new local time of day, in the new zone.
 * Deleted dates move with it (dropped when the rule changes). Returns the new DTSTART
 * and recurrence.
 */
export function moveSeries(
	s: SeriesTiming,
	slot: string,
	to: { start: string; timeZone: string; allDay: boolean; rule?: string | null },
): { startTime: string; recurrence: string[] } {
	const oldZone = zoneOf(s);
	const newZone = to.allDay ? 'UTC' : to.timeZone;
	const from = DateTime.fromJSDate(instant(slot), { zone: oldZone }).startOf('day');
	const moved = DateTime.fromJSDate(instant(to.start), { zone: newZone });
	const days = Math.round(moved.startOf('day').diff(from.setZone(newZone, { keepLocalTime: true }), 'days').days);
	const shift = (t: string | number) => {
		const day = DateTime.fromJSDate(instant(t), { zone: oldZone }).plus({ days });
		return DateTime.fromObject(
			{ year: day.year, month: day.month, day: day.day, hour: moved.hour, minute: moved.minute, second: moved.second },
			{ zone: newZone },
		).toJSDate();
	};
	const ruleChanged = Boolean(to.rule) && !sameRule(to.rule, rruleLine(s.recurrence));
	const next = { allDay: to.allDay, timeZone: to.timeZone };
	return {
		startTime: shift(s.startTime).toISOString(),
		recurrence: [
			to.rule ?? rruleLine(s.recurrence)!,
			...(ruleChanged ? [] : exdates(s).map((t) => exdateLine(shift(t), next))),
		],
	};
}

// ─────────────────────────── the repeat dropdown (WATTS UI) ───────────────────────────

export type RepeatPreset = 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'weekdays' | 'custom';

const RR_DAYS = [rr.RRule.MO, rr.RRule.TU, rr.RRule.WE, rr.RRule.TH, rr.RRule.FR, rr.RRule.SA, rr.RRule.SU];
const ORDINAL = ['', 'first', 'second', 'third', 'fourth', 'fifth'];

function onDate(start: DateParts) {
	const d = DateTime.fromObject({ year: start.y, month: start.mo, day: start.d }, { zone: 'UTC' });
	const n = Math.ceil(d.day / 7);
	return { d, weekday: RR_DAYS[d.weekday - 1]!, n, isLast: d.day + 7 > (d.daysInMonth ?? 31) };
}

/** Google's dropdown under the date: labels follow the start date. */
export function repeatPresets(start: DateParts): { value: RepeatPreset; label: string }[] {
	const { d, n, isLast } = onDate(start);
	const day = d.toFormat('cccc');
	const nth = n === 5 || isLast ? 'last' : ORDINAL[n];
	return [
		{ value: 'none', label: 'Does not repeat' },
		{ value: 'daily', label: 'Daily' },
		{ value: 'weekly', label: `Weekly on ${day}` },
		{ value: 'monthly', label: `Monthly on the ${nth} ${day}` },
		{ value: 'yearly', label: `Annually on ${d.toFormat('LLLL d')}` },
		{ value: 'weekdays', label: 'Every weekday (Monday to Friday)' },
		{ value: 'custom', label: 'Custom…' },
	];
}

/** The RRULE line for a preset (null for none / custom). */
export function presetRule(preset: RepeatPreset, start: DateParts): string | null {
	const { weekday, n, isLast } = onDate(start);
	const options: Record<string, Partial<RRuleOptions>> = {
		daily: { freq: rr.RRule.DAILY },
		weekly: { freq: rr.RRule.WEEKLY, byweekday: [weekday] },
		monthly: { freq: rr.RRule.MONTHLY, byweekday: [weekday.nth(n === 5 || isLast ? -1 : n)] },
		yearly: { freq: rr.RRule.YEARLY },
		weekdays: { freq: rr.RRule.WEEKLY, byweekday: RR_DAYS.slice(0, 5) },
	};
	return options[preset] ? ruleLine(options[preset]!, { allDay: false }) : null;
}

/** Which preset a stored rule is, so the dropdown shows it (else 'custom'). */
export function matchPreset(line: string | null, start: DateParts): RepeatPreset {
	if (!line) return 'none';
	for (const p of ['daily', 'weekly', 'monthly', 'yearly', 'weekdays'] as const) {
		if (sameRule(presetRule(p, start), line)) return p;
	}
	return 'custom';
}

/** Weekday of a date as rrule's Weekday, and which "nth" of its month it is. */
export function weekdayInfo(start: DateParts) {
	const { weekday, n, isLast } = onDate(start);
	return { weekday, n, isLast };
}
