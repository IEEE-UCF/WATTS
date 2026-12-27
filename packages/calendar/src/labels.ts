// Pure helpers for the label ↔ Google Calendar mapping.
//
// Google Calendar events carry a single-select `colorId` from a fixed set of 11.
// Our `event_labels` rows store that colorId directly, so the mapping is a
// pass-through with validation. The label slug is additionally written to the
// Google event's `extendedProperties.shared.wattsLabel` for human-readable
// filtering on the Google side.

/** Google Calendar's 11 built-in event colour ids. */
export const GOOGLE_COLOR_IDS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11'] as const;
export type GoogleColorId = (typeof GOOGLE_COLOR_IDS)[number];

export function isGoogleColorId(v: string | null | undefined): v is GoogleColorId {
	return !!v && (GOOGLE_COLOR_IDS as readonly string[]).includes(v);
}

/** Normalise a stored label colorId to something Google will accept, or undefined. */
export function toGoogleColorId(colorId: string | null | undefined): GoogleColorId | undefined {
	return isGoogleColorId(colorId) ? colorId : undefined;
}

// ── Title tags: "[Social] Board Game Night" ──
//
// Colours, native labels and extendedProperties don't survive outside Google's own
// UI: an iCal subscription, Apple Calendar or Outlook only sees the title. So the
// category is also written into the title as a short bracketed tag, the convention
// most club calendars use. The tag lives on the label (`event_labels.title_tag`);
// a label without one adds nothing. Our `events.title` never stores the tag; it's
// added on the way out and stripped on the way in.

/** Longest tag staff may set. Keeps titles readable in narrow calendar cells. */
export const TITLE_TAG_MAX = 24;

const LEADING_TAG_RE = /^\s*\[([^\][]{1,40})\]\s*/u;

/** "Board Game Night" + "Social" → "[Social] Board Game Night". No tag → the title as is. */
export function withTitleTag(title: string, tag: string | null | undefined): string {
	const t = tag?.trim();
	if (!t) return title;
	// Already tagged (someone typed it into the title) — don't double it.
	const lead = LEADING_TAG_RE.exec(title);
	if (lead && lead[1]!.trim().toLowerCase() === t.toLowerCase()) return title;
	return `[${t}] ${title}`;
}

/**
 * Split a leading "[Tag]" off a calendar title when it names one of `knownTags`
 * (case-insensitive). Unknown brackets ("[CANCELLED] …") are left in the title.
 * Returns the matched tag exactly as given in `knownTags`, or null.
 */
export function splitTitleTag(
	summary: string,
	knownTags: Iterable<string>,
): { title: string; tag: string | null } {
	const lead = LEADING_TAG_RE.exec(summary);
	if (!lead) return { title: summary.trim(), tag: null };
	const want = lead[1]!.trim().toLowerCase();
	for (const tag of knownTags) {
		if (tag.trim().toLowerCase() === want) {
			const rest = summary.slice(lead[0].length).trim();
			// "[Social]" alone: keep it as the title rather than leave it empty.
			return { title: rest || summary.trim(), tag };
		}
	}
	return { title: summary.trim(), tag: null };
}

/**
 * The 6 categories the chapter already uses, ported from
 * playground/Calendar Sync/categories.py. Used to seed `event_labels`; after that
 * the table is the source of truth and staff edit it in the admin UI.
 */
export const SEED_EVENT_LABELS = [
	{ name: 'General Body Meeting', slug: 'gbm', titleTag: 'GBM', colorId: '1', hex: '#a4bdfc', sortOrder: 10 },
	{ name: 'Technical Workshop', slug: 'workshop', titleTag: 'Workshop', colorId: '6', hex: '#ffb878', sortOrder: 20 },
	{ name: 'Social', slug: 'social', titleTag: 'Social', colorId: '5', hex: '#fbd75b', sortOrder: 30 },
	{ name: 'Professional Development', slug: 'pro-dev', titleTag: 'Pro Dev', colorId: '3', hex: '#dbadff', sortOrder: 40 },
	{ name: 'Service', slug: 'service', titleTag: 'Service', colorId: '2', hex: '#7ae7bf', sortOrder: 50 },
	{ name: 'Other', slug: 'other', titleTag: null, colorId: '8', hex: '#e1e1e1', sortOrder: 60 },
] as const;
