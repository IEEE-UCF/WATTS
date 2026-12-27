'use client';

// Repeat controls for the admin event form, laid out like Google Calendar's:
//   • the "Does not repeat ▾" dropdown with date-aware presets,
//   • the "Custom recurrence" dialog (repeat every N, on days, ends never/on/after),
//   • the "Edit / Delete recurring event" choice: This event / This and following / All.
// Rules are Google RRULE strings (@watts/calendar/recurrence), sent to the API as-is.

import { useState } from 'react';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@watts/ui/dialog';
import {
	MAX_OCCURRENCES,
	WEEKDAYS,
	buildRule,
	describeRule,
	matchPreset,
	nthWeekdayOf,
	parseRule,
	presetRule,
	repeatPresets,
	untilForDate,
	untilToDate,
	weekdayOf,
	type Freq,
	type RepeatPreset,
	type RuleParts,
	type Weekday,
} from '@watts/calendar/recurrence';

export type SeriesScope = 'this' | 'following' | 'all';

/** A calendar date from a datetime-local / date input value ("2026-10-27T18:00"). */
export interface DateParts {
	y: number;
	mo: number;
	d: number;
}

export function datePartsOf(input: string): DateParts | null {
	const m = /^(\d{4})-(\d{2})-(\d{2})/u.exec(input);
	return m ? { y: Number(m[1]), mo: Number(m[2]), d: Number(m[3]) } : null;
}

/** The form's repeat choice: a preset, or a custom RRULE. */
export interface RepeatValue {
	preset: RepeatPreset;
	/** Set when preset === 'custom'. */
	customRule: string | null;
}

export const NO_REPEAT: RepeatValue = { preset: 'none', customRule: null };

/** Form value for a stored rule (what the dropdown should show for it). */
export function repeatValueFor(
	rule: string | null | undefined,
	start: DateParts | null,
): RepeatValue {
	if (!rule) return NO_REPEAT;
	const preset = start ? matchPreset(rule, start) : 'custom';
	return preset === 'custom' ? { preset, customRule: rule } : { preset, customRule: null };
}

/** The RRULE a form value means, or null for "Does not repeat". */
export function ruleFor(value: RepeatValue, start: DateParts | null): string | null {
	if (value.preset === 'none') return null;
	if (value.preset === 'custom') return value.customRule;
	return start ? presetRule(value.preset, start) : null;
}

/** Same rule regardless of part order. */
export function sameRule(a: string | null, b: string | null): boolean {
	const norm = (r: string | null) => {
		const p = parseRule(r);
		return p ? buildRule(p) : null;
	};
	return norm(a) === norm(b);
}

const DAY_LETTERS: Record<Weekday, string> = {
	SU: 'S',
	MO: 'M',
	TU: 'T',
	WE: 'W',
	TH: 'T',
	FR: 'F',
	SA: 'S',
};
const DAY_NAMES: Record<Weekday, string> = {
	SU: 'Sunday',
	MO: 'Monday',
	TU: 'Tuesday',
	WE: 'Wednesday',
	TH: 'Thursday',
	FR: 'Friday',
	SA: 'Saturday',
};
const UNIT: Record<Freq, string> = {
	DAILY: 'day',
	WEEKLY: 'week',
	MONTHLY: 'month',
	YEARLY: 'year',
};
const ORDINAL = ['', 'first', 'second', 'third', 'fourth', 'fifth'];

// ─────────────────────────── the dropdown ───────────────────────────

export function RepeatSelect({
	value,
	onChange,
	start,
	allDay,
	timeZone,
	className,
}: {
	value: RepeatValue;
	onChange: (v: RepeatValue) => void;
	start: DateParts | null;
	allDay: boolean;
	timeZone: string;
	className?: string;
}) {
	const [customOpen, setCustomOpen] = useState(false);
	const presets = start
		? repeatPresets(start)
		: [{ value: 'none' as const, label: 'Does not repeat' }];
	const customLabel =
		value.preset === 'custom' && value.customRule && start
			? describeRule(value.customRule, start, timeZone)
			: null;

	return (
		<>
			<select
				id="repeat"
				aria-label="Repeat"
				// "custom:current" re-selects the existing custom rule without reopening the dialog.
				value={value.preset === 'custom' ? 'custom:current' : value.preset}
				onChange={(e) => {
					const v = e.target.value;
					if (v === 'custom:current') return;
					if (v === 'custom') setCustomOpen(true);
					else onChange({ preset: v as RepeatPreset, customRule: null });
				}}
				disabled={!start}
				className={className}
			>
				{presets
					.filter((p) => p.value !== 'custom')
					.map((p) => (
						<option key={p.value} value={p.value}>
							{p.label}
						</option>
					))}
				{customLabel && <option value="custom:current">{customLabel}</option>}
				<option value="custom">Custom…</option>
			</select>
			{start && (
				<CustomRecurrenceDialog
					open={customOpen}
					start={start}
					allDay={allDay}
					timeZone={timeZone}
					initialRule={ruleFor(value, start)}
					onCancel={() => setCustomOpen(false)}
					onDone={(rule) => {
						setCustomOpen(false);
						onChange(repeatValueFor(rule, start));
					}}
				/>
			)}
		</>
	);
}

// ─────────────────────────── "Custom recurrence" ───────────────────────────

type Ends = 'never' | 'on' | 'after';

function CustomRecurrenceDialog({
	open,
	start,
	allDay,
	timeZone,
	initialRule,
	onCancel,
	onDone,
}: {
	open: boolean;
	start: DateParts;
	allDay: boolean;
	timeZone: string;
	initialRule: string | null;
	onCancel: () => void;
	onDone: (rule: string) => void;
}) {
	return (
		<Dialog open={open} onOpenChange={(o) => !o && onCancel()}>
			<DialogContent className="sm:max-w-sm">
				{/* Remount per open so the fields start from the current rule. */}
				{open && (
					<CustomRecurrenceForm
						start={start}
						allDay={allDay}
						timeZone={timeZone}
						initialRule={initialRule}
						onCancel={onCancel}
						onDone={onDone}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function toDateInput(d: DateParts) {
	return `${d.y}-${String(d.mo).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
}

function CustomRecurrenceForm({
	start,
	allDay,
	timeZone,
	initialRule,
	onCancel,
	onDone,
}: {
	start: DateParts;
	allDay: boolean;
	timeZone: string;
	initialRule: string | null;
	onCancel: () => void;
	onDone: (rule: string) => void;
}) {
	const startDay = weekdayOf(start);
	const { n: nth, isLast } = nthWeekdayOf(start);
	const initial = parseRule(initialRule);

	const [freq, setFreq] = useState<Freq>(initial?.freq ?? 'WEEKLY');
	const [interval, setEvery] = useState(initial?.interval ?? 1);
	const [days, setDays] = useState<Weekday[]>(() => {
		const plain = initial?.byDay.filter((b) => b.n === undefined).map((b) => b.day) ?? [];
		return plain.length ? plain : [startDay];
	});
	const initialNth = initial?.byDay.find((b) => b.n !== undefined);
	const [monthly, setMonthly] = useState<'day' | 'nth' | 'last'>(
		initialNth ? (initialNth.n === -1 ? 'last' : 'nth') : 'day',
	);
	const [ends, setEnds] = useState<Ends>(
		initial?.count ? 'after' : initial?.until ? 'on' : 'never',
	);
	const [until, setUntil] = useState(() => {
		const d = initial?.until ? untilToDate(initial.until, timeZone) : null;
		if (d) return toDateInput(d);
		// Google suggests three months out.
		const t = new Date(Date.UTC(start.y, start.mo - 1 + 3, start.d));
		return t.toISOString().slice(0, 10);
	});
	const [count, setCount] = useState(initial?.count ?? 13);

	function build(): string {
		const parts: RuleParts = {
			freq,
			interval: Math.max(1, interval),
			byDay: [],
			byMonthDay: [],
			extra: {},
		};
		if (freq === 'WEEKLY') {
			parts.byDay = WEEKDAYS.filter((d) => days.includes(d)).map((day) => ({ day }));
		}
		if (freq === 'MONTHLY') {
			if (monthly === 'nth') parts.byDay = [{ n: Math.min(nth, 4), day: startDay }];
			else if (monthly === 'last') parts.byDay = [{ n: -1, day: startDay }];
			else parts.byMonthDay = [start.d];
		}
		if (ends === 'after') parts.count = Math.min(MAX_OCCURRENCES, Math.max(1, count));
		if (ends === 'on') {
			const d = datePartsOf(until);
			if (d) parts.until = untilForDate(d, { allDay, timeZone });
		}
		return buildRule(parts);
	}

	const field = 'rounded-md border border-input bg-card px-2 py-1.5 text-sm text-foreground';

	return (
		<>
			<DialogHeader>
				<DialogTitle>Custom recurrence</DialogTitle>
				<DialogDescription className="sr-only">
					Choose how often this event repeats and when it stops.
				</DialogDescription>
			</DialogHeader>

			<div className="space-y-5 text-sm">
				<div className="flex items-center gap-2">
					<span className="text-muted-foreground">Repeat every</span>
					<input
						type="number"
						min={1}
						max={99}
						aria-label="Interval"
						value={interval}
						onChange={(e) => setEvery(Number(e.target.value) || 1)}
						className={`${field} w-16`}
					/>
					<select
						aria-label="Frequency"
						value={freq}
						onChange={(e) => setFreq(e.target.value as Freq)}
						className={field}
					>
						{(Object.keys(UNIT) as Freq[]).map((f) => (
							<option key={f} value={f}>
								{UNIT[f]}
								{interval > 1 ? 's' : ''}
							</option>
						))}
					</select>
				</div>

				{freq === 'WEEKLY' && (
					<div>
						<p className="mb-2 text-muted-foreground">Repeat on</p>
						<div className="flex gap-1.5">
							{WEEKDAYS.map((d) => {
								const on = days.includes(d);
								return (
									<button
										key={d}
										type="button"
										aria-pressed={on}
										aria-label={DAY_NAMES[d]}
										title={DAY_NAMES[d]}
										onClick={() =>
											setDays((cur) =>
												on
													? cur.length > 1
														? cur.filter((x) => x !== d)
														: cur
													: [...cur, d],
											)
										}
										className={`h-8 w-8 rounded-full text-xs font-semibold ${
											on
												? 'bg-blue-600 text-white'
												: 'bg-secondary text-muted-foreground'
										}`}
									>
										{DAY_LETTERS[d]}
									</button>
								);
							})}
						</div>
					</div>
				)}

				{freq === 'MONTHLY' && (
					<select
						aria-label="Monthly on"
						value={monthly}
						onChange={(e) => setMonthly(e.target.value as typeof monthly)}
						className={`${field} w-full`}
					>
						<option value="day">Monthly on day {start.d}</option>
						{nth <= 4 && (
							<option value="nth">
								Monthly on the {ORDINAL[nth]} {DAY_NAMES[startDay]}
							</option>
						)}
						{isLast && (
							<option value="last">Monthly on the last {DAY_NAMES[startDay]}</option>
						)}
					</select>
				)}

				<fieldset>
					<legend className="mb-2 text-muted-foreground">Ends</legend>
					<div className="space-y-2">
						<label className="flex items-center gap-3">
							<input
								type="radio"
								name="ends"
								checked={ends === 'never'}
								onChange={() => setEnds('never')}
							/>
							Never
						</label>
						<label className="flex items-center gap-3">
							<input
								type="radio"
								name="ends"
								checked={ends === 'on'}
								onChange={() => setEnds('on')}
							/>
							<span className="w-12">On</span>
							<input
								type="date"
								aria-label="Ends on"
								value={until}
								min={toDateInput(start)}
								disabled={ends !== 'on'}
								onChange={(e) => setUntil(e.target.value)}
								className={`${field} disabled:opacity-50`}
							/>
						</label>
						<label className="flex items-center gap-3">
							<input
								type="radio"
								name="ends"
								checked={ends === 'after'}
								onChange={() => setEnds('after')}
							/>
							<span className="w-12">After</span>
							<input
								type="number"
								min={1}
								max={MAX_OCCURRENCES}
								aria-label="Occurrences"
								value={count}
								disabled={ends !== 'after'}
								onChange={(e) => setCount(Number(e.target.value) || 1)}
								className={`${field} w-20 disabled:opacity-50`}
							/>
							<span className="text-muted-foreground">occurrences</span>
						</label>
					</div>
				</fieldset>
			</div>

			<DialogFooter>
				<button
					type="button"
					onClick={onCancel}
					className="rounded-md px-4 py-2 text-sm text-muted-foreground"
				>
					Cancel
				</button>
				<button
					type="button"
					onClick={() => onDone(build())}
					className="rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white"
				>
					Done
				</button>
			</DialogFooter>
		</>
	);
}

// ─────────────────────────── "Edit / Delete recurring event" ───────────────────────────

export function SeriesScopeDialog({
	open,
	kind,
	allowThis = true,
	isFirst = false,
	busy = false,
	onCancel,
	onConfirm,
}: {
	open: boolean;
	kind: 'edit' | 'delete';
	/** False when the repeat rule itself changed (Google hides "This event" then). */
	allowThis?: boolean;
	/** First occurrence: "This and following" would equal "All events", so Google drops it. */
	isFirst?: boolean;
	busy?: boolean;
	onCancel: () => void;
	onConfirm: (scope: SeriesScope) => void;
}) {
	const options: { value: SeriesScope; label: string }[] = [
		...(allowThis ? [{ value: 'this' as const, label: 'This event' }] : []),
		...(isFirst ? [] : [{ value: 'following' as const, label: 'This and following events' }]),
		{ value: 'all', label: 'All events' },
	];
	const [scope, setScope] = useState<SeriesScope>(options[0]!.value);
	const current = options.some((o) => o.value === scope) ? scope : options[0]!.value;

	return (
		<Dialog open={open} onOpenChange={(o) => !o && !busy && onCancel()}>
			<DialogContent className="sm:max-w-xs">
				<DialogHeader>
					<DialogTitle>
						{kind === 'edit' ? 'Edit recurring event' : 'Delete recurring event'}
					</DialogTitle>
					<DialogDescription className="sr-only">
						Choose which occurrences of this repeating event to{' '}
						{kind === 'edit' ? 'change' : 'delete'}.
					</DialogDescription>
				</DialogHeader>
				<div className="space-y-3 py-1 text-sm">
					{options.map((o) => (
						<label key={o.value} className="flex items-center gap-3">
							<input
								type="radio"
								name="series-scope"
								checked={current === o.value}
								onChange={() => setScope(o.value)}
							/>
							{o.label}
						</label>
					))}
				</div>
				<DialogFooter>
					<button
						type="button"
						disabled={busy}
						onClick={onCancel}
						className="rounded-md px-4 py-2 text-sm text-muted-foreground"
					>
						Cancel
					</button>
					<button
						type="button"
						disabled={busy}
						onClick={() => onConfirm(current)}
						className={`rounded-md px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 ${
							kind === 'delete' ? 'bg-red-600' : 'bg-blue-600'
						}`}
					>
						{busy ? 'Saving…' : 'OK'}
					</button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
