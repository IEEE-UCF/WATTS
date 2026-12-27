// Recurring-event rules, kept in Google Calendar's own format.
//
// A series stores Google's `recurrence` array verbatim, e.g.
//   ["RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20270501T035959Z",
//    "EXDATE;TZID=America/New_York:20270105T190000"]
// so it round-trips to Google unchanged. This module is pure (no deps, safe in the
// browser): parse/build the RRULE parts the repeat picker edits, Google's preset list
// ("Weekly on Tuesday", "Monthly on the second Tuesday"…), the human description, and
// EXDATE / UNTIL helpers. Expanding a rule into dates lives in @watts/core
// (event-series.ts), which uses the `rrule` library for full RFC 5545 coverage.

export type Freq = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
export type Weekday = 'SU' | 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA';

export const WEEKDAYS: readonly Weekday[] = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const WEEKDAY_NAMES: Record<Weekday, string> = {
	SU: 'Sunday',
	MO: 'Monday',
	TU: 'Tuesday',
	WE: 'Wednesday',
	TH: 'Thursday',
	FR: 'Friday',
	SA: 'Saturday',
};
const ORDINALS: Record<number, string> = {
	1: 'first',
	2: 'second',
	3: 'third',
	4: 'fourth',
	5: 'fifth',
	[-1]: 'last',
};
const MONTH_NAMES = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December',
];

/** Longest series we materialise / accept from the picker. Matches Google's 730-instance cap closely enough. */
export const MAX_OCCURRENCES = 730;

// ─────────────────────────── wall-clock time in a zone ───────────────────────────

/** A local date-time in some zone, month 1-12. */
export interface Wall {
	y: number;
	mo: number;
	d: number;
	h: number;
	mi: number;
	s: number;
}

const partsFmt = new Map<string, Intl.DateTimeFormat>();
function fmtFor(timeZone: string) {
	let f = partsFmt.get(timeZone);
	if (!f) {
		f = new Intl.DateTimeFormat('en-US', {
			timeZone,
			hourCycle: 'h23',
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
			hour: '2-digit',
			minute: '2-digit',
			second: '2-digit',
		});
		partsFmt.set(timeZone, f);
	}
	return f;
}

/** The wall-clock time an instant shows in `timeZone`. */
export function utcToWall(instant: Date | string | number, timeZone: string): Wall {
	const t = new Date(instant);
	const p = Object.fromEntries(fmtFor(timeZone).formatToParts(t).map((x) => [x.type, x.value]));
	return {
		y: Number(p.year),
		mo: Number(p.month),
		d: Number(p.day),
		h: Number(p.hour) % 24,
		mi: Number(p.minute),
		s: Number(p.second),
	};
}

function wallAsUtcMs(w: Wall): number {
	return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s);
}

/** The instant a wall-clock time in `timeZone` happens at (DST-aware). */
export function wallToUtc(w: Wall, timeZone: string): Date {
	const guess = wallAsUtcMs(w);
	const offset = (ts: number) => wallAsUtcMs(utcToWall(ts, timeZone)) - ts;
	let ts = guess - offset(guess);
	const second = offset(ts);
	if (guess - second !== ts) ts = guess - second;
	return new Date(ts);
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** "20270105T190000" (no zone) — Google's TZID-qualified local form. */
export function wallStamp(w: Wall): string {
	return `${pad(w.y, 4)}${pad(w.mo)}${pad(w.d)}T${pad(w.h)}${pad(w.mi)}${pad(w.s)}`;
}

/** "20270105T000000Z" */
export function utcStamp(instant: Date | string | number): string {
	return wallStamp(utcToWall(instant, 'UTC')) + 'Z';
}

/** "20270105" */
export function dateStamp(w: Pick<Wall, 'y' | 'mo' | 'd'>): string {
	return `${pad(w.y, 4)}${pad(w.mo)}${pad(w.d)}`;
}

/** Parse "20270105", "20270105T190000" or "20270105T190000Z" (Z → UTC, else `timeZone`). */
export function parseStamp(stamp: string, timeZone: string): Date | null {
	const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/u.exec(stamp.trim());
	if (!m) return null;
	const w: Wall = {
		y: Number(m[1]),
		mo: Number(m[2]),
		d: Number(m[3]),
		h: Number(m[4] ?? 0),
		mi: Number(m[5] ?? 0),
		s: Number(m[6] ?? 0),
	};
	return m[7] || !m[4] ? new Date(wallAsUtcMs(w)) : wallToUtc(w, timeZone);
}

/** Day of week (SU..SA) of a wall date. */
export function weekdayOf(w: Pick<Wall, 'y' | 'mo' | 'd'>): Weekday {
	return WEEKDAYS[new Date(Date.UTC(w.y, w.mo - 1, w.d)).getUTCDay()]!;
}

/** Which "nth weekday" of its month a date is: 1..5, plus whether it's also the last one. */
export function nthWeekdayOf(w: Pick<Wall, 'y' | 'mo' | 'd'>): { n: number; isLast: boolean } {
	const n = Math.ceil(w.d / 7);
	const daysInMonth = new Date(Date.UTC(w.y, w.mo, 0)).getUTCDate();
	return { n, isLast: w.d + 7 > daysInMonth };
}

// ─────────────────────────── RRULE parts ───────────────────────────

export interface ByDay {
	/** Ordinal for MONTHLY/YEARLY ("2TU" → 2, "-1FR" → -1); undefined for plain days. */
	n?: number;
	day: Weekday;
}

export interface RuleParts {
	freq: Freq;
	interval: number;
	byDay: ByDay[];
	byMonthDay: number[];
	count?: number;
	/** Raw UNTIL value as written ("20270501T035959Z" or "20270501"). */
	until?: string;
	/** Anything else (BYSETPOS, BYMONTH, WKST…) — kept verbatim so imported rules survive. */
	extra: Record<string, string>;
}

/** The RRULE line out of a recurrence array (first one), or null. */
export function rruleLine(recurrence: readonly string[] | null | undefined): string | null {
	return recurrence?.find((l) => /^RRULE:/iu.test(l.trim()))?.trim() ?? null;
}

/** Parse "RRULE:FREQ=WEEKLY;BYDAY=TU,TH;COUNT=10" (prefix optional). Null if not a usable rule. */
export function parseRule(line: string | null | undefined): RuleParts | null {
	if (!line) return null;
	const body = line.trim().replace(/^RRULE:/iu, '');
	const kv: Record<string, string> = {};
	for (const part of body.split(';')) {
		const [k, v] = part.split('=');
		if (k && v !== undefined) kv[k.trim().toUpperCase()] = v.trim();
	}
	const freq = kv.FREQ as Freq | undefined;
	if (!freq || !['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(freq)) return null;
	const byDay: ByDay[] = [];
	for (const tok of (kv.BYDAY ?? '').split(',').filter(Boolean)) {
		const m = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/u.exec(tok.toUpperCase());
		if (!m) return null;
		byDay.push({ n: m[1] ? Number(m[1]) : undefined, day: m[2] as Weekday });
	}
	const byMonthDay = (kv.BYMONTHDAY ?? '')
		.split(',')
		.filter(Boolean)
		.map(Number)
		.filter((n) => Number.isInteger(n));
	const extra: Record<string, string> = {};
	for (const [k, v] of Object.entries(kv)) {
		if (!['FREQ', 'INTERVAL', 'BYDAY', 'BYMONTHDAY', 'COUNT', 'UNTIL'].includes(k)) extra[k] = v;
	}
	const interval = kv.INTERVAL ? Math.max(1, Number(kv.INTERVAL) || 1) : 1;
	const count = kv.COUNT ? Number(kv.COUNT) || undefined : undefined;
	return { freq, interval, byDay, byMonthDay, count, until: kv.UNTIL, extra };
}

/** Build "RRULE:…" from parts. Order follows Google's own output. */
export function buildRule(p: RuleParts): string {
	const out = [`FREQ=${p.freq}`];
	if (p.until) out.push(`UNTIL=${p.until}`);
	if (p.count) out.push(`COUNT=${p.count}`);
	if (p.interval > 1) out.push(`INTERVAL=${p.interval}`);
	if (p.byDay.length) out.push(`BYDAY=${p.byDay.map((b) => `${b.n ?? ''}${b.day}`).join(',')}`);
	if (p.byMonthDay.length) out.push(`BYMONTHDAY=${p.byMonthDay.join(',')}`);
	for (const [k, v] of Object.entries(p.extra)) out.push(`${k}=${v}`);
	return `RRULE:${out.join(';')}`;
}

/**
 * UNTIL value for "ends on <date>" (inclusive, the event's local date). Google writes
 * timed events as the end of that local day in UTC, all-day events as a bare date.
 */
export function untilForDate(
	date: Pick<Wall, 'y' | 'mo' | 'd'>,
	opts: { allDay: boolean; timeZone: string },
): string {
	if (opts.allDay) return dateStamp(date);
	return utcStamp(wallToUtc({ ...date, h: 23, mi: 59, s: 59 }, opts.timeZone));
}

/** UNTIL that ends a series just before `occurrenceStart` (for "this and following" splits). */
export function untilBefore(occurrenceStart: string | Date, opts: { allDay: boolean }): string {
	const t = new Date(occurrenceStart).getTime();
	if (opts.allDay) return dateStamp(utcToWall(t - 86_400_000, 'UTC'));
	return utcStamp(t - 1000);
}

/** The local date an UNTIL value means, for display / the "ends on" picker. */
export function untilToDate(until: string, timeZone: string): Pick<Wall, 'y' | 'mo' | 'd'> | null {
	const t = parseStamp(until, timeZone);
	if (!t) return null;
	const bare = !until.includes('T');
	const w = utcToWall(t, bare ? 'UTC' : timeZone);
	return { y: w.y, mo: w.mo, d: w.d };
}

// ─────────────────────────── EXDATE ───────────────────────────

/** Google-style EXDATE line for one cancelled occurrence. */
export function exdateLine(
	occurrenceStart: string | Date,
	opts: { allDay: boolean; timeZone: string },
): string {
	if (opts.allDay) return `EXDATE;VALUE=DATE:${dateStamp(utcToWall(occurrenceStart, 'UTC'))}`;
	return `EXDATE;TZID=${opts.timeZone}:${wallStamp(utcToWall(occurrenceStart, opts.timeZone))}`;
}

/** Every excluded instant (ms) in a recurrence array's EXDATE lines. */
export function exdateTimes(recurrence: readonly string[], fallbackTimeZone: string): Set<number> {
	const out = new Set<number>();
	for (const raw of recurrence) {
		const line = raw.trim();
		if (!/^EXDATE/iu.test(line)) continue;
		const colon = line.indexOf(':');
		if (colon < 0) continue;
		const params = line.slice(0, colon);
		const tz = /TZID=([^;:]+)/iu.exec(params)?.[1] ?? fallbackTimeZone;
		for (const stamp of line.slice(colon + 1).split(',')) {
			const t = parseStamp(stamp, tz);
			if (t) out.add(t.getTime());
		}
	}
	return out;
}

// ─────────────────────────── Google's preset list ───────────────────────────

export type RepeatPreset = 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'weekdays' | 'custom';

const WEEKDAY_SET: Weekday[] = ['MO', 'TU', 'WE', 'TH', 'FR'];

/** The dropdown Google shows under the date: labels depend on the start date. */
export function repeatPresets(start: Pick<Wall, 'y' | 'mo' | 'd'>): { value: RepeatPreset; label: string }[] {
	const day = weekdayOf(start);
	const { n, isLast } = nthWeekdayOf(start);
	const nth = n === 5 || isLast ? 'last' : ORDINALS[n];
	return [
		{ value: 'none', label: 'Does not repeat' },
		{ value: 'daily', label: 'Daily' },
		{ value: 'weekly', label: `Weekly on ${WEEKDAY_NAMES[day]}` },
		{ value: 'monthly', label: `Monthly on the ${nth} ${WEEKDAY_NAMES[day]}` },
		{ value: 'yearly', label: `Annually on ${MONTH_NAMES[start.mo - 1]} ${start.d}` },
		{ value: 'weekdays', label: 'Every weekday (Monday to Friday)' },
		{ value: 'custom', label: 'Custom…' },
	];
}

/** RRULE for a preset (null for none/custom). */
export function presetRule(preset: RepeatPreset, start: Pick<Wall, 'y' | 'mo' | 'd'>): string | null {
	const day = weekdayOf(start);
	const { n, isLast } = nthWeekdayOf(start);
	const base: RuleParts = { freq: 'DAILY', interval: 1, byDay: [], byMonthDay: [], extra: {} };
	switch (preset) {
		case 'daily':
			return buildRule(base);
		case 'weekly':
			return buildRule({ ...base, freq: 'WEEKLY', byDay: [{ day }] });
		case 'monthly':
			return buildRule({ ...base, freq: 'MONTHLY', byDay: [{ n: n === 5 || isLast ? -1 : n, day }] });
		case 'yearly':
			return buildRule({ ...base, freq: 'YEARLY' });
		case 'weekdays':
			return buildRule({ ...base, freq: 'WEEKLY', byDay: WEEKDAY_SET.map((d) => ({ day: d })) });
		default:
			return null;
	}
}

/** Which preset a stored rule is, so the dropdown shows it (else 'custom'). */
export function matchPreset(line: string | null, start: Pick<Wall, 'y' | 'mo' | 'd'>): RepeatPreset {
	if (!line) return 'none';
	const norm = (l: string | null) => (l ? buildRule(parseRule(l)!) : null);
	const parsed = parseRule(line);
	if (!parsed) return 'custom';
	const current = buildRule(parsed);
	for (const p of ['daily', 'weekly', 'monthly', 'yearly', 'weekdays'] as const) {
		if (norm(presetRule(p, start)) === current) return p;
	}
	return 'custom';
}

// ─────────────────────────── description ───────────────────────────

function list(items: string[]): string {
	if (items.length <= 1) return items.join('');
	return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/**
 * Google's summary line: "Weekly on Tuesday", "Every 2 weeks on Monday and Wednesday",
 * "Monthly on the second Tuesday", "Annually on December 26", "Every weekday",
 * "…, until May 1, 2027", "…, 10 times". `start` is the series' first local date.
 */
export function describeRule(
	line: string | null | undefined,
	start: Pick<Wall, 'y' | 'mo' | 'd'>,
	timeZone = 'America/New_York',
): string | null {
	const p = parseRule(line);
	if (!p) return null;
	const every = (unit: string) => (p.interval > 1 ? `Every ${p.interval} ${unit}s` : null);
	let text: string;
	const days = p.byDay.filter((b) => b.n === undefined).map((b) => b.day);
	const isWeekdays = days.length === 5 && WEEKDAY_SET.every((d) => days.includes(d));

	switch (p.freq) {
		case 'DAILY':
			text = every('day') ?? 'Daily';
			break;
		case 'WEEKLY': {
			if (isWeekdays && p.interval === 1) {
				text = 'Every weekday';
				break;
			}
			const names = (days.length ? WEEKDAYS.filter((d) => days.includes(d)) : [weekdayOf(start)]).map(
				(d) => WEEKDAY_NAMES[d],
			);
			text = `${every('week') ?? 'Weekly'} on ${list(names)}`;
			break;
		}
		case 'MONTHLY': {
			const head = every('month') ?? 'Monthly';
			const nth = p.byDay.find((b) => b.n !== undefined);
			if (nth) text = `${head} on the ${ORDINALS[nth.n!] ?? `${nth.n}th`} ${WEEKDAY_NAMES[nth.day]}`;
			else text = `${head} on day ${p.byMonthDay[0] ?? start.d}`;
			break;
		}
		case 'YEARLY':
			text = `${every('year') ?? 'Annually'} on ${MONTH_NAMES[start.mo - 1]} ${start.d}`;
			break;
	}
	if (p.count) text += `, ${p.count} ${p.count === 1 ? 'time' : 'times'}`;
	else if (p.until) {
		const d = untilToDate(p.until, timeZone);
		if (d) text += `, until ${MONTH_NAMES[d.mo - 1]!.slice(0, 3)} ${d.d}, ${d.y}`;
	}
	return text;
}
