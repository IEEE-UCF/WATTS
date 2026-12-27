/**
 * Validation for /events and the weekly board (src/modules/events/upcomingEvents.ts):
 * which events still count as upcoming, and how the embed shows them. No Discord or
 * database needed:
 *
 *   pnpm --filter @watts/bot check:events
 *
 * Exits non-zero if any case fails.
 */
import { buildEventsEmbed, stillOn, type UpcomingEvent } from '../src/modules/events/upcomingEvents.ts';

let failures = 0;

function check(label: string, ok: boolean, detail = '') {
	console.log(`${ok ? '  PASS' : '✗ FAIL'}  ${label}${detail && !ok ? `\n         ${detail}` : ''}`);
	if (!ok) failures++;
}

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
// Thu Nov 5 2026, 9 PM Eastern (EST) = Fri Nov 6, 02:00 UTC: Eastern and UTC disagree on the date.
const now = Date.parse('2026-11-06T02:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();

function event(overrides: Partial<UpcomingEvent> = {}): UpcomingEvent {
	return {
		id: 'e1',
		number: 12,
		title: 'GBM #1',
		slug: 'gbm-1',
		location: 'HEC 101',
		startTime: iso(now + 2 * HOUR),
		endTime: iso(now + 3 * HOUR + 30 * MIN),
		allDay: false,
		...overrides,
	};
}

/** All-day, stored Google-style: UTC midnights with an exclusive end. */
function allDay(firstDay: string, dayAfterLast: string | null): UpcomingEvent {
	return event({ allDay: true, startTime: `${firstDay}T00:00:00.000Z`, endTime: dayAfterLast ? `${dayAfterLast}T00:00:00.000Z` : null });
}

// ---------------------------------------------------------------------------
console.log('\nstill upcoming?\n');

check('future timed event', stillOn(event(), now));
check('in progress (started, not ended)', stillOn(event({ startTime: iso(now - HOUR), endTime: iso(now + HOUR) }), now));
check('ended an hour ago → gone', !stillOn(event({ startTime: iso(now - 3 * HOUR), endTime: iso(now - HOUR) }), now));
check('no end, started → gone', !stillOn(event({ startTime: iso(now - MIN), endTime: null }), now));
check('no end, starts later → kept', stillOn(event({ endTime: null }), now));
check('all-day today (Nov 5), though UTC says Nov 6 → kept', stillOn(allDay('2026-11-05', '2026-11-06'), now));
check('all-day yesterday (Nov 4) → gone', !stillOn(allDay('2026-11-04', '2026-11-05'), now));
check('all-day Nov 3–5, last day today → kept', stillOn(allDay('2026-11-03', '2026-11-06'), now));
check('all-day today, no end → kept', stillOn(allDay('2026-11-05', null), now));
// The database hands timestamps back in Postgres's format, not ISO.
check('Postgres timestamp format, in progress → kept', stillOn(event({ startTime: '2026-11-06 01:00:00+00', endTime: '2026-11-06 03:00:00+00' }), now));
check('Postgres timestamp format, ended → gone', !stillOn(event({ startTime: '2026-11-05 23:00:00+00', endTime: '2026-11-06 01:00:00+00' }), now));
check('Postgres all-day today → kept', stillOn(event({ allDay: true, startTime: '2026-11-05 00:00:00+00', endTime: '2026-11-06 00:00:00+00' }), now));

// ---------------------------------------------------------------------------
console.log('\nembed\n');

const client = { config: { embed: { color: '#FFC72C' }, siteUrl: 'https://www.ieeeucf.com/' } };
const fields = (events: UpcomingEvent[]) => buildEventsEmbed(client, events, now).toJSON().fields ?? [];
const startSec = Math.floor((now + 2 * HOUR) / 1000);

const [timed] = fields([event()]);
check('title is the field name', timed?.name === 'GBM #1', timed?.name);
check('time + relative time', timed?.value.includes(`<t:${startSec}:f> (<t:${startSec}:R>)`) === true, timed?.value);
check('location', timed?.value.includes('📍 HEC 101') === true, timed?.value);
check('duration', timed?.value.includes('⏱️ 1h 30m') === true, timed?.value);
check('links the event page', timed?.value.includes('🔗 [Event page](https://www.ieeeucf.com/events/12/gbm-1)') === true, timed?.value);

const [ongoing] = fields([event({ startTime: iso(now - HOUR), endTime: iso(now + HOUR) })]);
check('in progress → "happening now"', ongoing?.value.includes('(happening now)') === true, ongoing?.value);

const [blank] = fields([event({ title: '  ', location: ' ', slug: null, endTime: null })]);
check('blank title → Untitled Event', blank?.name === 'Untitled Event', blank?.name);
check('blank location → TBA', blank?.value.includes('📍 TBA/Check Announcement') === true, blank?.value);
check('no end → no duration', blank?.value.includes('⏱️') === false, blank?.value);
check('no slug → /events/<n>/event', blank?.value.includes('https://www.ieeeucf.com/events/12/event)') === true, blank?.value);

const [single] = fields([allDay('2026-11-05', '2026-11-06')]);
check('all-day: its UTC date, no time or duration', single?.value.startsWith('🗓️ Thu, Nov 5 · all day') === true && !single.value.includes('<t:') && !single.value.includes('⏱️'), single?.value);
const [multi] = fields([allDay('2026-11-05', '2026-11-08')]);
check('multi-day all-day: first – last day', multi?.value.startsWith('🗓️ Thu, Nov 5 – Sat, Nov 7 · all day') === true, multi?.value);

const many = Array.from({ length: 30 }, (_, i) => event({ id: `e${i}`, number: i + 1, title: `Event ${i + 1}` }));
const capped = buildEventsEmbed(client, many, now).toJSON();
check('caps at 25 fields (Discord limit)', capped.fields?.length === 25, String(capped.fields?.length));
check('says how many and links the full list', capped.description === 'Showing the first 25 of 30. All events: https://www.ieeeucf.com/events', capped.description);
check('no description when everything fits', buildEventsEmbed(client, [event()], now).toJSON().description === undefined);

console.log(failures ? `\n✗ ${failures} failed\n` : '\nAll passed\n');
process.exit(failures ? 1 : 0);
