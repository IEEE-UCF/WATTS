'use client';

// Repeat controls for the admin event form, laid out like Google Calendar's:
//   • the "Does not repeat ▾" dropdown with date-aware presets,
//   • the "Custom recurrence" dialog (repeat every N, on days, ends never/on/after).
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
	RRule,
	describeRecurrence,
	matchPreset,
	presetRule,
	repeatPresets,
	ruleLine,
	ruleOptions,
	sameRule,
	untilDate,
	untilForDate,
	weekdayInfo,
	type DateParts,
	type RepeatPreset,
	type RRuleOptions,
} from '@watts/calendar/recurrence';

export { sameRule, type DateParts };

/** A calendar date from a datetime-local / date input value ("2026-10-27T18:00"). */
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

/** rrule weekday index (0 = Monday … 6 = Sunday), shown Sunday-first like Google. */
const DAY_ORDER = [6, 0, 1, 2, 3, 4, 5];
const DAY_LETTERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const RR_DAYS = [RRule.MO, RRule.TU, RRule.WE, RRule.TH, RRule.FR, RRule.SA, RRule.SU];
const FREQS = [RRule.DAILY, RRule.WEEKLY, RRule.MONTHLY, RRule.YEARLY];
const UNIT: Record<number, string> = {
	[RRule.DAILY]: 'day',
	[RRule.WEEKLY]: 'week',
	[RRule.MONTHLY]: 'month',
	[RRule.YEARLY]: 'year',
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
			? describeRecurrence({
					recurrence: [value.customRule],
					// Any instant on the start date, in the event's own zone.
					startTime: untilForDate(start, { allDay, timeZone }).toISOString(),
					timeZone,
					allDay,
				})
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
	const { weekday, n: nth, isLast } = weekdayInfo(start);
	const startDay = weekday.weekday;
	// rrule's normalised options for the current rule (missing parts filled from the start date).
	const initial = initialRule
		? new RRule({
				...ruleOptions(initialRule),
				dtstart: new Date(Date.UTC(start.y, start.mo - 1, start.d)),
			}).options
		: null;

	const [freq, setFreq] = useState<number>(initial?.freq ?? RRule.WEEKLY);
	const [interval, setEvery] = useState(initial?.interval ?? 1);
	const [days, setDays] = useState<number[]>(() =>
		initial?.byweekday?.length ? [...initial.byweekday] : [startDay],
	);
	const initialNth = initial?.bynweekday?.[0];
	const [monthly, setMonthly] = useState<'day' | 'nth' | 'last'>(
		initialNth ? (initialNth[1] === -1 ? 'last' : 'nth') : 'day',
	);
	const [ends, setEnds] = useState<Ends>(
		initial?.count ? 'after' : initial?.until ? 'on' : 'never',
	);
	const [until, setUntil] = useState(() => {
		if (initial?.until) return toDateInput(untilDate(initial.until, { allDay, timeZone }));
		// Google suggests three months out.
		const t = new Date(Date.UTC(start.y, start.mo - 1 + 3, start.d));
		return t.toISOString().slice(0, 10);
	});
	const [count, setCount] = useState(initial?.count ?? 13);

	function build(): string {
		const options: Partial<RRuleOptions> = { freq, interval: Math.max(1, interval) };
		if (freq === RRule.WEEKLY) {
			options.byweekday = [...days].sort((a, b) => a - b).map((d) => RR_DAYS[d]!);
		}
		if (freq === RRule.MONTHLY) {
			if (monthly === 'nth') options.byweekday = [weekday.nth(Math.min(nth, 4))];
			else if (monthly === 'last') options.byweekday = [weekday.nth(-1)];
			else options.bymonthday = [start.d];
		}
		if (ends === 'after') options.count = Math.min(MAX_OCCURRENCES, Math.max(1, count));
		if (ends === 'on') {
			const d = datePartsOf(until);
			if (d) options.until = untilForDate(d, { allDay, timeZone });
		}
		return ruleLine(options, { allDay });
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
						onChange={(e) => setFreq(Number(e.target.value))}
						className={field}
					>
						{FREQS.map((f) => (
							<option key={f} value={f}>
								{UNIT[f]}
								{interval > 1 ? 's' : ''}
							</option>
						))}
					</select>
				</div>

				{freq === RRule.WEEKLY && (
					<div>
						<p className="mb-2 text-muted-foreground">Repeat on</p>
						<div className="flex gap-1.5">
							{DAY_ORDER.map((d) => {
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

				{freq === RRule.MONTHLY && (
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

// ─────────────────────────── "Edit repeating event" ───────────────────────────

export type SeriesEditScope = 'this' | 'following';

/** Asked when saving a date of a repeating event: which dates the change applies to. */
export function EditScopeDialog({
	open,
	ruleChanged,
	isFirst,
	busy = false,
	onCancel,
	onConfirm,
}: {
	open: boolean;
	/** The repeat itself changed: that can only apply from this date on. */
	ruleChanged: boolean;
	/** First date: "following" is the whole series. */
	isFirst: boolean;
	busy?: boolean;
	onCancel: () => void;
	onConfirm: (scope: SeriesEditScope) => void;
}) {
	const options: { value: SeriesEditScope; label: string }[] = [
		...(ruleChanged ? [] : [{ value: 'this' as const, label: 'This date only' }]),
		{
			value: 'following',
			label: isFirst ? 'All dates in the series' : 'This date and following',
		},
	];
	const [scope, setScope] = useState<SeriesEditScope>('this');
	const current = options.some((o) => o.value === scope) ? scope : options[0]!.value;

	return (
		<Dialog open={open} onOpenChange={(o) => !o && !busy && onCancel()}>
			<DialogContent className="sm:max-w-xs">
				<DialogHeader>
					<DialogTitle>Edit repeating event</DialogTitle>
					<DialogDescription>Which dates should this change apply to?</DialogDescription>
				</DialogHeader>
				<div className="space-y-3 py-1 text-sm">
					{options.map((o) => (
						<label key={o.value} className="flex items-center gap-3">
							<input
								type="radio"
								name="edit-scope"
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
						className="rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
					>
						{busy ? 'Saving…' : 'OK'}
					</button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
