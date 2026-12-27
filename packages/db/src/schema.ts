import { pgTable, uuid, foreignKey, varchar, boolean, date, integer, serial, text, timestamp, pgEnum, index, unique, uniqueIndex, jsonb, check } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm/sql/sql';
import { relations } from "drizzle-orm";

// ==== Enums ====

export const majorEnums = pgEnum("major_enum", [
// Arts and Humanities
	"Art (BA)",
	"Bachelor of Design in Architecture (BDes)",
	"Emerging Media (BFA)",
	"English (BA)",
	"French and Francophone Studies (BA)",
	"History (BA)",
	"Humanities and Cultural Studies (BA)",
	"Latin American Caribbean and Latinx Studies (BA)",
	"Music (BA)",
	"Music Education (BME)",
	"Music: Performance (BM)",
	"Philosophy (BA)",
	"Religion and Cultural Studies (BA)",
	"Spanish (BA)",
	"Studio Art (BFA)",
	"Theatre (BA)",
	"Theatre (BFA)",
	"Writing and Rhetoric (BA)",

	// Business
	"Accounting (BSBA)",
	"Business Economics (BSBA)",
	"Economics (BS)",
	"Finance (BSBA)",
	"Integrated Business (BSBA)",
	"Management (BSBA)",
	"Marketing (BSBA)",
	"Real Estate (BSBA)",

	// Community Innovation and Education
	"Career and Technical Education (BS)",
	"Criminal Justice (BA)",
	"Criminal Justice (BS)",
	"Early Childhood Development and Education (BS)",
	"Elementary Education (BS)",
	"Emergency Management (BA)",
	"Emergency Management (BS)",
	"Environmental Science (BS)",
	"Exceptional Student Education (BS)",
	"Health Informatics (BS)",
	"Health Informatics and Information Management (BS)",
	"Health Information Management (BS)",
	"Health Services Administration (BS)",
	"Integrative General Studies (BGS)",
	"Interdisciplinary Studies (BA)",
	"Interdisciplinary Studies (BS)",
	"Leadership (BA)",
	"Leadership (BS)",
	"Legal Studies (BA)",
	"Legal Studies (BS)",
	"Nonprofit Management (BA)",
	"Nonprofit Management (BS)",
	"Public Administration (BA)",
	"Public Administration (BS)",
	"Secondary Education (BS)",
	"Sustainability (BA)",
	"Sustainability (BS)",
	"Teacher Education (BS)",

	// Engineering and Computer Science
	"Aerospace Engineering (BSAE)",
	"Civil Engineering (BSCE)",
	"Computer Engineering (BSCpE)",
	"Computer Science (BS)",
	"Construction Engineering (BSConE)",
	"Electrical Engineering (BSEE)",
	"Environmental Engineering (BSVE)",
	"Industrial Engineering (BSIE)",
	"Information Technology (BS)",
	"Materials Science and Engineering (BS)",
	"Mechanical Engineering (BSME)",

	// Health Professions and Sciences
	"Communication Sciences and Disorders (BS)",
	"General Health Studies (BS)",
	"Health Sciences (BS)",
	"Interdisciplinary Healthcare Studies (BS)",
	"Kinesiology (BS)",
	"Social Work (BSW)",

	// Hospitality Management
	"Entertainment Management (BS)",
	"Event Management (BS)",
	"Hospitality Management (BS)",
	"Lifestyle Community Management (BS)",
	"Lodging and Restaurant Management (BS)",
	"Senior Living Management (BS)",
	"Theme Park and Attraction Management (BS)",

	// Medicine
	"Biomedical Sciences (BS)",
	"Biotechnology (BS)",
	"Medical Laboratory Sciences (BS)",
	"Molecular and Cellular Biology (BS)",
	"Molecular Microbiology (BS)",

	// Nursing
	"Nursing (BSN)",
	"Nursing RN (BSN)",

	// Optics and Photonics
	"Photonic Science and Engineering (BSPSE)",

	// Sciences
	"Actuarial Science (BS)",
	"Advertising / Public Relations (BA)",
	"Anthropology (BA)",
	"Biology (BS)",
	"Chemistry (BA)",
	"Chemistry (BS)",
	"Communication (BA)",
	"Communication and Conflict (BA)",
	"Data Science (BS)",
	"Digital Media (BA)",
	"Film (BA)",
	"Film (BFA)",
	"Forensic Science (BS)",
	"Integrated Sciences and Technology (BS)",
	"International and Global Studies (BA)",
	"Journalism (BA)",
	"Mathematics (BS)",
	"Media Production and Management (BA)",
	"Physics (BA)",
	"Physics (BS)",
	"Political Science (BA)",
	"Psychology (BS)",
	"Social Sciences (BS)",
	"Sociology (BA)",
	"Sociology (BS)",
	"Statistics (BS)",

	// Pre-professional Programs
	"Biology (BS) - Pre-Health Professional",
	"Biology (BS) - Zoology and Pre-Veterinarian Science",
	"Business Economics (BSBA) - Pre-Law",
	"Pre-chiropractic",
	"Pre-dental",
	"Health Sciences (BS) - Pre-Clinical Track",
	"Pre-medical",
	"Pre-optometry",
	"Pre-osteopathy",
	"Pre-pharmacy",
	"Pre-podiatry",
	"Political Science (BA) - Prelaw",
	"Undecided",

]);

// Officer Roles: Executive Chair, Executive Vice Chair, Executive Secretary, Executive Treasurer, Committee Lead
export const officerRoleEnum = pgEnum('officer_role_enum', [
	'Executive Chair',
	'Vice Chair',
	'Treasurer',
	'Secretary',
	'Project Chair',
	'Workshop Chair',
	'Conference Chair',
	'Outreach Chair',
	'Service Chair',
	'Social Chair',
	'Professional Development Chair',
	'Marketing Chair',
	'Software Chair',
]);

// Granular capability grants live in member_permissions.permission as a plain string.
// The vocabulary is defined in code — see @watts/permissions (CAPABILITIES).

// Gender: Male (M), Female (F), Non-Binary (NB), Other (O), Prefer Not to Say (PNTS)
export const genderEnum = pgEnum('gender_enum', [
	'M', 'F', 'NB', 'O', 'PNTS',
]);

// Semester a member expects to graduate in; paired with members.graduation_year.
export const graduationTermEnum = pgEnum('graduation_term_enum', [
	'spring', 'summer', 'fall',
]);

// Where a project sits on the public /projects page. Declaration order is sort order:
// current projects are listed before past ones.
export const projectStatusEnum = pgEnum('project_status_enum', [
	'current', 'past',
]);

// Sponsorship Tiers: Bronze, Silver, Gold
export const sponsorshipTierEnum = pgEnum('sponsorship_tier_enum', [
	'Bronze',
	'Silver',
	'Gold',
]);

// Event Host Types: club, committee, project, member
export const eventHostTypeEnum = pgEnum('event_host_type_enum', [
	'club',
	'committee',
	'project',
	'member',
]);

// Visibility for uploaded event photos
export const photoVisibilityEnum = pgEnum('photo_visibility_enum', [
	'public',
	'members',
	'private',
]);

// Site-content CMS (see apps/ieeeucfcom/docs/site-content/ARCHITECTURE.md)
export const mediaAssetKindEnum = pgEnum('media_asset_kind_enum', ['image', 'animated', 'document']);
export const contentScopeTypeEnum = pgEnum('content_scope_type_enum', ['global', 'committee', 'project']);
export const officerGroupEnum = pgEnum('officer_group_enum', ['executive', 'chair']);
export const contentRevisionStatusEnum = pgEnum('content_revision_status_enum', [
	'pending',
	'published',
	'rejected',
	'superseded',
]);

// ==== Schemas ====

// basically we need this for authentication with nextauth and drizzle, and we need to link it in members
export const Users = pgTable("users", {
  	id: uuid("id").primaryKey().defaultRandom(),
  	name: text("name"),
  	email: varchar("email", { length: 255 }).notNull().unique(),
  	emailVerified: timestamp("email_verified", { withTimezone: true }),
  	image: text("image"), // pull from discord
  	discordId: varchar("discord_id", { length: 64 }),
});

export const Accounts = pgTable("accounts", {
	id: uuid("id").primaryKey().defaultRandom(),
	userId: uuid("user_id").notNull().references(() => Users.id, { onDelete: "cascade" }),
	type: varchar("type", { length: 255 }).$type<"oauth">().notNull(),
	provider: varchar("provider", { length: 255 }).notNull(),
	providerAccountId: varchar("provider_account_id", { length: 255 }).notNull(),
	refresh_token: text("refresh_token"),
	access_token: text("access_token"),
	expires_at: integer("expires_at"), // must be integer for NextAuth
	token_type: varchar("token_type", { length: 255 }),
	scope: varchar("scope", { length: 255 }),
	id_token: text("id_token"),
	session_state: varchar("session_state", { length: 255 }),
});

export const Sessions = pgTable("sessions", {
	sessionToken: varchar("session_token", { length: 255 }).primaryKey(),
	userId: uuid("user_id").notNull().references(() => Users.id, { onDelete: "cascade" }),
	expires: timestamp("expires", { withTimezone: true }).notNull(),
});

// Members
export const Members = pgTable('members', {
	id: uuid('id').primaryKey().defaultRandom(),
	userId: uuid("user_id").references(() => Users.id, { onDelete: "cascade" }), // we reference that authentication information
	firstName: varchar('first_name', { length: 255 }).notNull(),
	middleName: varchar('middle_name', { length: 255 }),
	lastName: varchar('last_name', { length: 255 }).notNull(),
	officerRole: officerRoleEnum('officer_role'),
	administrator: boolean('administrator').notNull().default(false),
	officerStatus: boolean('officer_status').notNull().default(false),
	biography: text('biography'),
	duesPaid: boolean('dues_paid').notNull().default(false),
	discordId: varchar('discord_id', { length: 64 }).unique(),
	dateOfBirth: date('date_of_birth').notNull(),
	personalEmail: varchar('personal_email', { length: 255 }).notNull().unique(),
	ucfEmail: varchar('ucf_email', { length: 255 }).notNull().unique(),
	phoneNumber: varchar('phone_number', { length: 20 }),
	major: majorEnums('major').notNull(), // Check on this to maybe add like a default list of majors or smth similar
	gender: genderEnum('gender').notNull(),
	graduationYear: integer('graduation_year').notNull(),
	// Nullable: members who registered before this existed only gave a year.
	graduationTerm: graduationTermEnum('graduation_term'),
	// Double majors etc. `major` stays the primary (résumé export folders by it).
	additionalMajors: majorEnums('additional_majors').array().notNull().default(sql`'{}'`),
	portraitUrl: varchar('portrait_url', { length: 500 }),
	resumeURL: text('resume_url'), // app-facing retrieval path: /api/files/resume/{memberId}
	resumeKey: varchar('resume_key', { length: 512 }), // storage key (e.g. resumes/{userId}.pdf)
	resumeFileName: varchar('resume_file_name', { length: 255 }), // sanitized original filename, display only
	resumeUploadedAt: timestamp('resume_uploaded_at', { withTimezone: true }),
	resumeOnedrivePath: text('resume_onedrive_path'), // set by the archive job
	linkedinURL: text('linkedin_url'),
	githubURL: text('github_url'),
	websiteURL: text('website_url'),
	// Self-reported onboarding signals — neither is verified against an external API
	// (IEEE / KnightConnect), they're just what the member says on /settings.
	ieeeMembershipNumber: varchar('ieee_membership_number', { length: 32 }),
	knightConnectLinked: boolean('knight_connect_linked').notNull().default(false),
	active: boolean('active').notNull().default(true),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => sql`now()`),
}, (table) => [
	index('members_idx_id').on(table.id),
	index('members_idx_discordId').on(table.discordId),
	index('members_idx_personal_email').on(table.personalEmail),
	index('members_idx_ucf_email').on(table.ucfEmail),
	index('members_idx_officer_status').on(table.officerStatus),
	index('members_idx_officer_role').on(table.officerRole),
	index('members_idx_administrator').on(table.administrator),
	index('members_idx_dues_paid').on(table.duesPaid),
	index('members_idx_graduation_year').on(table.graduationYear),
	index('members_idx_major').on(table.major),
	index('members_idx_gender').on(table.gender),
	index('members_idx_created_at').on(table.createdAt),
	index('members_idx_updated_at').on(table.updatedAt),
	index('members_idx_full_name').on(table.firstName, table.lastName),
]);

// Committees
export const Committees = pgTable('committees', {
	id: uuid('id').primaryKey().defaultRandom(),
	title: varchar('title', { length: 255 }).notNull(),
	slug: varchar('slug', { length: 64 }).unique(), // URL-friendly identifier, smth like "software" committee or "solarcar" project
	about: text('about').notNull(),
	chairId: uuid('chair_id').notNull().references(() => Members.id, { onDelete: 'cascade' }),
	discordRoleId: varchar('discord_role_id', { length: 64 }),
	// Public page (/committees/[slug]) — edited through content_revisions.
	tagline: varchar('tagline', { length: 255 }),
	applyUrl: varchar('apply_url', { length: 500 }),
	heroAssetId: uuid('hero_asset_id'),
	galleryAssetIds: uuid('gallery_asset_ids').array().notNull().default(sql`'{}'::uuid[]`),
	published: boolean('published').notNull().default(false),
	active: boolean('active').notNull().default(true),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => sql`now()`),
}, (table) => [
	index('committees_idx_id').on(table.id),
	index('committees_idx_title').on(table.title),
	index('committees_idx_slug').on(table.slug),
	index('committees_idx_chair_id').on(table.chairId),
	index('committees_idx_created_at').on(table.createdAt),
	index('committees_idx_updated_at').on(table.updatedAt),
]);
// CommitteeMembers: Join table for many-to-many relation between Committees and Members
export const CommitteeMembers = pgTable('committee_members', {
	id: uuid('id').primaryKey().defaultRandom(),
	committeeId: uuid('committee_id').notNull().references(() => Committees.id, { onDelete: 'cascade' }),
	memberId: uuid('member_id').notNull().references(() => Members.id, { onDelete: 'cascade' }),
	isChair: boolean('is_chair').notNull().default(false),
}, (table) => [
	index('committee_members_idx_id').on(table.id),
	index('committee_members_idx_committee_id').on(table.committeeId),
	index('committee_members_idx_member_id').on(table.memberId),
	index('committee_members_idx_is_chair').on(table.isChair),
	unique('committee_member_unique').on(table.committeeId, table.memberId),
]);

// EventLabels: the adjustable category set staff manage in /admin/events/labels.
// Each label maps to one of Google Calendar's 11 built-in colour ids; the slug is
// mirrored onto the Google event's extendedProperties.shared.wattsLabel. Adding a
// label is a row insert — no migration, no deploy.
export const EventLabels = pgTable("event_labels", {
	id: uuid("id").defaultRandom().primaryKey().notNull(),
	name: varchar("name", { length: 64 }).notNull(),
	slug: varchar("slug", { length: 32 }).notNull(),
	colorId: varchar("color_id", { length: 2 }), // Google Calendar colorId "1".."11" (label-less calendars)
	googleLabelId: varchar("google_label_id", { length: 64 }), // native event-label UUID (calendars with Event Labels)
	hex: varchar("hex", { length: 7 }), // display swatch on our side, e.g. "#a4bdfc"
	sortOrder: integer("sort_order").default(0).notNull(),
	active: boolean("active").default(true).notNull(),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("event_labels_idx_slug").using("btree", table.slug.asc().nullsLast().op("text_ops")),
	index("event_labels_idx_sort_order").using("btree", table.sortOrder.asc().nullsLast().op("int4_ops")),
	unique("event_labels_slug_unique").on(table.slug),
]);

// EventSeries: one row per recurring event, mirroring a Google Calendar recurring
// master. `recurrence` is Google's own array (RRULE + EXDATE lines) so it round-trips
// unchanged. Each occurrence is still a normal `events` row (check-in, photos, its own
// page), linked by events.series_id + events.original_start_time; rows exist up to
// `materialized_until` and are extended as time passes (@watts/core/event-series).
export const EventSeries = pgTable("event_series", {
	id: uuid("id").defaultRandom().primaryKey().notNull(),
	recurrence: jsonb("recurrence").$type<string[]>().notNull(),
	// DTSTART: the first occurrence's start/end. end - start = every occurrence's length.
	startTime: timestamp("start_time", { withTimezone: true, mode: 'string' }).notNull(),
	endTime: timestamp("end_time", { withTimezone: true, mode: 'string' }),
	timeZone: varchar("time_zone", { length: 64 }).default('America/New_York').notNull(),
	allDay: boolean("all_day").default(false).notNull(),
	// false once "Delete → All events" ran; restoring any occurrence brings the series back.
	active: boolean("active").default(true).notNull(),
	googleCalendarEventId: varchar("google_calendar_event_id", { length: 256 }),
	materializedUntil: timestamp("materialized_until", { withTimezone: true, mode: 'string' }).notNull(),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	index("event_series_idx_google_calendar_event_id").using("btree", table.googleCalendarEventId.asc().nullsLast().op("text_ops")),
	index("event_series_idx_materialized_until").using("btree", table.materializedUntil.asc().nullsLast().op("timestamptz_ops")),
]);

// Events
export const Events = pgTable("events", {
	id: uuid().defaultRandom().primaryKey().notNull(),
	// Short permanent number for public URLs: /events/[number]/[slug]. The slug is just
	// the readable part and follows the title; the number is what's looked up.
	number: serial("number").notNull(),
	title: varchar({ length: 255 }).notNull(),
	location: varchar({ length: 255 }).notNull(),
	committeeId: uuid("committee_id"),
	description: text().notNull(),
	flyerUrl: varchar("flyer_url", { length: 500 }),
	rsvpLink: varchar("rsvp_link", { length: 500 }),
	photoUrls: text("photo_urls"),
	createdAt: timestamp("created_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
	slug: varchar({ length: 64 }),
	startTime: timestamp("start_time", { withTimezone: true, mode: 'string' }).notNull(),
	endTime: timestamp("end_time", { withTimezone: true, mode: 'string' }),
	requiresDues: boolean("requires_dues").default(false).notNull(),
	active: boolean().default(true).notNull(),

	// ── Calendar / Discord sync (website is the source of truth) ──
	labelId: uuid("label_id"),
	isGlobal: boolean("is_global").default(false).notNull(), // also publish a Discord scheduled event
	hidden: boolean("hidden").default(false).notNull(), // kept in the system but excluded from the public/dashboard feed (holidays, breaks…)
	timeZone: varchar("time_zone", { length: 64 }).default('America/New_York').notNull(),
	allDay: boolean("all_day").default(false).notNull(),
	googleCalendarEventId: varchar("google_calendar_event_id", { length: 256 }),
	discordScheduledEventId: varchar("discord_scheduled_event_id", { length: 64 }),
	// The flyerUrl last pushed as the Discord event's cover image — lets the bot
	// detect a flyer added/replaced after the scheduled event was created.
	discordFlyerSyncedUrl: varchar("discord_flyer_synced_url", { length: 500 }),
	// pending | synced | error | skipped  (skipped = no Google credentials configured)
	syncStatus: varchar("sync_status", { length: 16 }).default('pending').notNull(),
	lastSyncedAt: timestamp("last_synced_at", { withTimezone: true, mode: 'string' }),
	createdByUserId: uuid("created_by_user_id"),
	pingCreatorOnUpdate: boolean("ping_creator_on_update").default(false).notNull(),
	// Per-event Discord reminder settings; unset keys use the defaults in
	// @watts/core/event-notifications. Sent reminders are logged in event_notifications.
	notificationSettings: jsonb("notification_settings").$type<EventNotificationSettings>().default({}).notNull(),

	// ── Recurring series (Google-style) ──
	seriesId: uuid("series_id"),
	// The slot the series rule gave this occurrence (Google's originalStartTime). Stays put
	// when this one occurrence is moved, so it still identifies the instance.
	originalStartTime: timestamp("original_start_time", { withTimezone: true, mode: 'string' }),
	// Edited on its own ("This event") → pushed to Google as an instance exception.
	seriesOverride: boolean("series_override").default(false).notNull(),
}, (table) => [
	index("events_idx_committee_id").using("btree", table.committeeId.asc().nullsLast().op("uuid_ops")),
	index("events_idx_created_at").using("btree", table.createdAt.asc().nullsLast().op("timestamptz_ops")),
	index("events_idx_id").using("btree", table.id.asc().nullsLast().op("uuid_ops")),
	index("events_idx_location").using("btree", table.location.asc().nullsLast().op("text_ops")),
	index("events_idx_start_time").using("btree", table.startTime.asc().nullsLast().op("timestamptz_ops")),
	index("events_idx_time_desc").using("btree", table.startTime.desc().nullsFirst().op("timestamptz_ops")),
	index("events_idx_title").using("btree", table.title.asc().nullsLast().op("text_ops")),
	index("events_idx_updated_at").using("btree", table.updatedAt.asc().nullsLast().op("timestamptz_ops")),
	index("events_idx_label_id").using("btree", table.labelId.asc().nullsLast().op("uuid_ops")),
	index("events_idx_google_calendar_event_id").using("btree", table.googleCalendarEventId.asc().nullsLast().op("text_ops")),
	index("events_idx_is_global").using("btree", table.isGlobal.asc().nullsLast().op("bool_ops")),
	index("events_idx_series").using("btree", table.seriesId.asc().nullsLast().op("uuid_ops"), table.originalStartTime.asc().nullsLast().op("timestamptz_ops")),
	foreignKey({
		columns: [table.seriesId],
		foreignColumns: [EventSeries.id],
		name: "events_series_id_event_series_id_fk",
	}).onDelete("set null"),
	foreignKey({
		columns: [table.committeeId],
		foreignColumns: [Committees.id],
		name: "events_committee_id_committees_id_fk",
	}).onDelete("cascade"),
	foreignKey({
		columns: [table.labelId],
		foreignColumns: [EventLabels.id],
		name: "events_label_id_event_labels_id_fk",
	}).onDelete("set null"),
	foreignKey({
		columns: [table.createdByUserId],
		foreignColumns: [Users.id],
		name: "events_created_by_user_id_users_id_fk",
	}).onDelete("set null"),
	unique("events_number_unique").on(table.number),
	// Not unique: two "IEEE Office Hours" can share a slug, the number tells them apart.
	index("events_idx_slug").on(table.slug),
]);
// EventAttendees: Join table for many-to-many relation between Events and Members
/** Per-event reminder settings (events.notification_settings). Absent keys → defaults. */
export interface EventNotificationSettings {
	/** Officer heads-up shortly before the event starts (open check-in). */
	officerReminder?: boolean;
	/** Minutes before the start for the officer heads-up. */
	officerReminderMinutes?: number;
	/** Officer wrap-up nudge (no photos / check-ins after the event). */
	wrapUp?: boolean;
	/** Hours after the event ends before the wrap-up nudge goes out. */
	wrapUpDelayHours?: number;
}

/**
 * One row per (event, reminder kind) the Discord bot has handled — the bot's memory of
 * what it already sent, so restarts never repeat a reminder. status: sent | skipped | failed.
 */
export const EventNotifications = pgTable('event_notifications', {
	id: uuid('id').primaryKey().defaultRandom(),
	eventId: uuid('event_id').notNull().references(() => Events.id, { onDelete: 'cascade' }),
	kind: varchar('kind', { length: 32 }).notNull(),
	status: varchar('status', { length: 16 }).notNull(),
	/** Why it was skipped / failed, or a short summary of what was sent. */
	detail: varchar('detail', { length: 255 }),
	discordMessageId: varchar('discord_message_id', { length: 64 }),
	createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).defaultNow().notNull(),
}, (table) => [
	unique('event_notifications_event_kind_unique').on(table.eventId, table.kind),
]);

export const EventAttendees = pgTable('event_attendees', {
	id: uuid('id').primaryKey().defaultRandom(),
	eventId: uuid('event_id').notNull().references(() => Events.id, { onDelete: 'cascade' }),
	memberId: uuid('member_id').notNull().references(() => Members.id, { onDelete: 'cascade' }),
	timestamp: timestamp('timestamp', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
	index('event_attendees_idx_id').on(table.id),
	index('event_attendees_idx_event_id').on(table.eventId),
	index('event_attendees_idx_member_id').on(table.memberId),
	unique('event_attendee_unique').on(table.eventId, table.memberId),
]);

export const roomReservationStatusEnum = pgEnum('room_reservation_status_enum', [
	'unsubmitted',
	'pending',
	'confirmed',
	'rejected'
]);

export const RoomReservations = pgTable('room_reservations', {
	id: uuid('id').primaryKey().defaultRandom(),
	eventId: uuid('event_id').notNull().references(() => Events.id, { onDelete: 'cascade' }),
	status: roomReservationStatusEnum('status').notNull().default('unsubmitted'),
	room: varchar('room', { length: 255 }),
	reservationNumber: varchar('reservation_number', { length: 64 }),
	isManualOverride: boolean('is_manual_override').notNull().default(false),
	lastAnnouncedStatus: roomReservationStatusEnum('last_announced_status'),
	lastAnnouncedRoom: varchar('last_announced_room', { length: 255 }),
	confirmedAt: timestamp('confirmed_at', { withTimezone: true, mode: 'string' }),
	createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
	updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow().$onUpdate(() => sql`now()`),
}, (table) => [
	index('room_reservations_idx_event_id').on(table.eventId),
]);

// ProjectCategories: the adjustable category set officers manage in /admin/projects.
// Mirrors EventLabels — adding a category is a row insert, no migration, no deploy.
export const ProjectCategories = pgTable('project_categories', {
	id: uuid('id').defaultRandom().primaryKey().notNull(),
	name: varchar('name', { length: 64 }).notNull(),
	slug: varchar('slug', { length: 32 }).notNull(),
	sortOrder: integer('sort_order').default(0).notNull(),
	archived: boolean('archived').default(false).notNull(),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => sql`now()`),
}, (table) => [
	index('project_categories_idx_slug').on(table.slug),
	index('project_categories_idx_sort_order').on(table.sortOrder),
	unique('project_categories_slug_unique').on(table.slug),
]);

// Projects
export const Projects = pgTable('projects', {
	id: uuid('id').primaryKey().defaultRandom(),
	title: varchar('title', { length: 255 }).notNull(),
	slug: varchar('slug', { length: 64 }).unique(), // URL-friendly identifier, smth like "software" committee or "solarcar" project
	overview: text('overview').notNull(),
	projectLead: text('project_lead'), // Temporary plain-text lead name until ProjectMembers join is sufficient
	hardwareInfo: text('hardware_info'),
	softwareInfo: text('software_info'),
	skills: text('skills'), // Comma-separated list of skills (e.g. "Python, C++, Machine Learning")
	photoUrls: text('photo_urls').array(),
	categoryId: uuid('category_id'),
	// Discord role granted to any ProjectMembers row (member-tier access to the project's channel).
	discordRoleId: varchar('discord_role_id', { length: 64 }),
	// Discord role additionally granted when ProjectMembers.isLead = true.
	discordLeadRoleId: varchar('discord_lead_role_id', { length: 64 }),
	discordChannelId: varchar('discord_channel_id', { length: 64 }),
	// Public page (/projects/[slug]) — edited through content_revisions.
	tagline: varchar('tagline', { length: 255 }),
	heroAssetId: uuid('hero_asset_id'),
	galleryAssetIds: uuid('gallery_asset_ids').array().notNull().default(sql`'{}'::uuid[]`),
	published: boolean('published').notNull().default(false),
	// Public /projects grouping + order. Lowest sort_order within "current" is shown first,
	// so the top of the list is the featured project. `active` stays "not deleted".
	status: projectStatusEnum('status').notNull().default('current'),
	sortOrder: integer('sort_order').notNull().default(0),
	active: boolean('active').notNull().default(true),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => sql`now()`),
}, (table) => [
	index('projects_idx_id').on(table.id),
	index('projects_idx_title').on(table.title),
	index('projects_idx_slug').on(table.slug),
	index('projects_idx_created_at').on(table.createdAt),
	index('projects_idx_updated_at').on(table.updatedAt),
	index('projects_idx_category_id').on(table.categoryId),
	foreignKey({
		columns: [table.categoryId],
		foreignColumns: [ProjectCategories.id],
		name: 'projects_category_id_project_categories_id_fk',
	}).onDelete('set null'),
]);
// ProjectMembers: Join table for many-to-many relation between Projects and Members
export const ProjectMembers = pgTable('project_members', {
	id: uuid('id').primaryKey().defaultRandom(),
	projectId: uuid('project_id').notNull().references(() => Projects.id, { onDelete: 'cascade' }),
	memberId: uuid('member_id').notNull().references(() => Members.id, { onDelete: 'cascade' }),
	isLead: boolean('is_lead').notNull().default(false),
}, (table) => [
	index('project_members_idx_id').on(table.id),
	index('project_members_idx_project_id').on(table.projectId),
	index('project_members_idx_member_id').on(table.memberId),
	index('project_members_idx_is_lead').on(table.isLead),
	unique('project_member_unique').on(table.projectId, table.memberId),
]);

export const projectMembershipRequestStatusEnum = pgEnum('project_membership_request_status_enum', [
	'pending',
	'approved',
	'denied',
]);

// ProjectMembershipRequests: self-service "request to join" a project, reviewed by a
// project lead or an officer/admin before a ProjectMembers row is created. Officers
// and admins can still bypass this entirely via the existing instant addProjectMember
// path — this table only models the reviewed path.
export const ProjectMembershipRequests = pgTable('project_membership_requests', {
	id: uuid('id').primaryKey().defaultRandom(),
	projectId: uuid('project_id').notNull().references(() => Projects.id, { onDelete: 'cascade' }),
	memberId: uuid('member_id').notNull().references(() => Members.id, { onDelete: 'cascade' }),
	status: projectMembershipRequestStatusEnum('status').notNull().default('pending'),
	message: text('message'),
	requestedByMemberId: uuid('requested_by_member_id').notNull().references(() => Members.id),
	reviewedByMemberId: uuid('reviewed_by_member_id').references(() => Members.id),
	reviewNote: text('review_note'),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => sql`now()`),
	reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
}, (table) => [
	index('project_membership_requests_idx_project_id').on(table.projectId),
	index('project_membership_requests_idx_member_id').on(table.memberId),
	index('project_membership_requests_idx_status').on(table.status),
	uniqueIndex('project_membership_requests_pending_unique')
		.on(table.projectId, table.memberId)
		.where(sql`${table.status} = 'pending'`),
]);

// Sponsorships
export const Sponsorships = pgTable('sponsorships', {
	id: uuid('id').primaryKey().defaultRandom(),
	companyName: varchar('company_name', { length: 255 }).notNull(),
	moneyDonated: integer('money_donated'),
	description: text('description'),
	tier: sponsorshipTierEnum('tier').notNull(),
	companyLogoUrl: varchar('company_logo_url', { length: 500 }),
	logoAssetId: uuid('logo_asset_id'),
	sortOrder: integer('sort_order').notNull().default(0),
	websiteUrl: varchar('website_url', { length: 500 }),
	contactEmail: varchar('contact_email', { length: 255 }),
	active: boolean('active').notNull().default(true),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => sql`now()`),
}, (table) => [
	index('sponsorships_idx_id').on(table.id),
	index('sponsorships_idx_company_name').on(table.companyName),
	index('sponsorships_idx_tier').on(table.tier),
	index('sponsorships_idx_created_at').on(table.createdAt),
	index('sponsorships_idx_updated_at').on(table.updatedAt),
]);

// Awards
export const Awards = pgTable('awards', {
	id: uuid('id').primaryKey().defaultRandom(),
	category: varchar('category', { length: 255 }).notNull(),
	eventName: varchar('event_name', { length: 255 }).notNull(),
	place: varchar('place', { length: 64 }).notNull(),
	year: integer('year').notNull(),
	projectId: uuid('project_id').references(() => Projects.id, { onDelete: 'set null' }),
	memberId: uuid('member_id').references(() => Members.id, { onDelete: 'set null' }),
	description: text('description'),
	active: boolean('active').notNull().default(true),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => sql`now()`),
}, (table) => [
	index('awards_idx_id').on(table.id),
	index('awards_idx_year').on(table.year),
	index('awards_idx_project_id').on(table.projectId),
	index('awards_idx_member_id').on(table.memberId),
]);

// AppSettings — generic key/value config an admin edits in-app (feature flags etc.).
export const AppSettings = pgTable('app_settings', {
	key: varchar('key', { length: 64 }).primaryKey(),
	value: text('value').notNull(), // JSON-encoded
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => sql`now()`),
});

// MeetingTimes
export const MeetingTimes = pgTable('meeting_times', {
	id: uuid('id').primaryKey().defaultRandom(),
	title: varchar('title', { length: 255 }).notNull(),
	dayOfWeek: integer('day_of_week').notNull(),
	startTime: varchar('start_time', { length: 8 }).notNull(),
	endTime: varchar('end_time', { length: 8 }),
	location: varchar('location', { length: 255 }),
	active: boolean('active').notNull().default(true),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => sql`now()`),
}, (table) => [
	index('meeting_times_idx_id').on(table.id),
	index('meeting_times_idx_day_of_week').on(table.dayOfWeek),
]);

// ==== Relations ====

export const UsersRelations = relations(Users, ({ one }) => ({
	member: one(Members, {
		fields: [Users.id],
		references: [Members.userId],
	}),
}));

export const MembersRelations = relations(Members, ({ one }) => ({
  	user: one(Users, {
		fields: [Members.userId],
		references: [Users.id],
	}),
}));

export const AccountRelations = relations(Accounts, ({ one }) => ({
	user: one(Users, {
		fields: [Accounts.userId],
		references: [Users.id],
	}),
}));

export const SessionRelations = relations(Sessions, ({ one }) => ({
	user: one(Users, {
		fields: [Sessions.userId],
		references: [Users.id],
	}),
}));

// MemberPermissions: Delegated or custom permissions for members
export const MemberPermissions = pgTable(
	'member_permissions',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		memberId: uuid('member_id')
			.notNull()
			.references(() => Members.id, { onDelete: 'cascade' }),
		grantedById: uuid('granted_by_id').references(() => Members.id, { onDelete: 'set null' }), // who granted the permission
		contextType: varchar('context_type', { length: 32 }).notNull().default('global'), // 'global' | 'committee' | 'project'
		contextId: uuid('context_id'), // links to a specific committee/project if applicable
		permission: varchar('permission', { length: 64 }).notNull(), // capability key — see @watts/permissions
		active: boolean('active').notNull().default(true),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		expiresAt: timestamp('expires_at', { withTimezone: true }), // optional expiration for temporary access
	},
	(table) => [
		index('member_permissions_idx_member').on(table.memberId),
		index('member_permissions_idx_context').on(table.contextType, table.contextId),
		unique('member_permission_unique').on(
			table.memberId,
			table.contextType,
			table.contextId,
			table.permission,
		),
	],
);

// EventPhotos: photos uploaded for an event (admin-uploaded in v1).
// The row id doubles as the storage filename stem: {id}.jpg / {id}_thumb.jpg / {id}_orig.jpg
export const EventPhotos = pgTable('event_photos', {
	id: uuid('id').primaryKey().defaultRandom(),
	eventId: uuid('event_id').notNull().references(() => Events.id, { onDelete: 'cascade' }),
	uploadedByUserId: uuid('uploaded_by_user_id').references(() => Users.id, { onDelete: 'set null' }),

	// bytes / location
	webKey: varchar('web_key', { length: 512 }).notNull(),
	thumbKey: varchar('thumb_key', { length: 512 }),
	originalKey: varchar('original_key', { length: 512 }), // null once archived + deleted from live store
	webUrl: text('web_url').notNull(), // public URL used by the gallery
	onedrivePath: text('onedrive_path'), // set by the archive job
	contentType: varchar('content_type', { length: 100 }).notNull(),
	sizeBytes: integer('size_bytes').notNull(),
	width: integer('width'),
	height: integer('height'),
	checksumSha256: varchar('checksum_sha256', { length: 64 }),
	archivedAt: timestamp('archived_at', { withTimezone: true }),
	originalDeletedAt: timestamp('original_deleted_at', { withTimezone: true }),

	// provenance
	sourceFilename: varchar('source_filename', { length: 255 }),

	// classification / lookup
	caption: text('caption'),
	tags: text('tags').array().notNull().default(sql`'{}'::text[]`),
	takenAt: timestamp('taken_at', { withTimezone: true }), // from EXIF, before re-encode strips it
	featured: boolean('featured').notNull().default(false),
	// All uploads land private (officers/admins only). A photo becomes visible in the
	// public event feed only when explicitly set to 'public'.
	visibility: photoVisibilityEnum('visibility').notNull().default('private'),
	approved: boolean('approved').notNull().default(true), // officer uploads trusted; stays for phase-2 attendee uploads
	searchText: text('search_text').notNull().default(''), // caption + tags + filename, populated by the app

	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
	index('event_photos_idx_event_id').on(table.eventId),
	index('event_photos_idx_uploaded_by').on(table.uploadedByUserId),
	index('event_photos_idx_approved').on(table.approved),
	index('event_photos_idx_featured').on(table.featured),
	index('event_photos_idx_created_at').on(table.createdAt),
	index('event_photos_idx_taken_at').on(table.takenAt),
	index('event_photos_idx_search').using('gin', sql`to_tsvector('english', ${table.searchText})`),
]);

// UploadEvents: lightweight per-user, per-kind log for rate-limit cooldown checks (no Redis).
export const UploadEvents = pgTable('upload_events', {
	id: uuid('id').primaryKey().defaultRandom(),
	userId: uuid('user_id').notNull().references(() => Users.id, { onDelete: 'cascade' }),
	kind: varchar('kind', { length: 32 }).notNull(), // 'resume' | 'event-photo'
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
	index('upload_events_idx_user_kind_created').on(table.userId, table.kind, table.createdAt),
]);

export const EventPhotosRelations = relations(EventPhotos, ({ one }) => ({
	event: one(Events, {
		fields: [EventPhotos.eventId],
		references: [Events.id],
	}),
	uploadedBy: one(Users, {
		fields: [EventPhotos.uploadedByUserId],
		references: [Users.id],
	}),
}));

export const RoomReservationsRelations = relations(RoomReservations, ({ one }) => ({
	event: one(Events, {
		fields: [RoomReservations.eventId],
		references: [Events.id],
	}),
}));

// Infer Types
export type Member = typeof Members.$inferSelect;
export type NewMember = typeof Members.$inferInsert;
export type Event = typeof Events.$inferSelect;
export type NewEvent = typeof Events.$inferInsert;
export type EventLabel = typeof EventLabels.$inferSelect;
export type NewEventLabel = typeof EventLabels.$inferInsert;
export type EventAttendee = typeof EventAttendees.$inferSelect;
export type NewEventAttendee = typeof EventAttendees.$inferInsert;
export type Project = typeof Projects.$inferSelect;
export type NewProject = typeof Projects.$inferInsert;
export type ProjectMember = typeof ProjectMembers.$inferSelect;
export type NewProjectMember = typeof ProjectMembers.$inferInsert;
export type ProjectCategory = typeof ProjectCategories.$inferSelect;
export type NewProjectCategory = typeof ProjectCategories.$inferInsert;
export type ProjectMembershipRequest = typeof ProjectMembershipRequests.$inferSelect;
export type NewProjectMembershipRequest = typeof ProjectMembershipRequests.$inferInsert;
export type Committee = typeof Committees.$inferSelect;
export type NewCommittee = typeof Committees.$inferInsert;
export type CommitteeMember = typeof CommitteeMembers.$inferSelect;
export type NewCommitteeMember = typeof CommitteeMembers.$inferInsert;
export type Sponsorship = typeof Sponsorships.$inferSelect;
export type NewSponsorship = typeof Sponsorships.$inferInsert;
export type MemberPermission = typeof MemberPermissions.$inferSelect;
export type NewMemberPermission = typeof MemberPermissions.$inferInsert;
export type Award = typeof Awards.$inferSelect;
export type NewAward = typeof Awards.$inferInsert;
export type MeetingTime = typeof MeetingTimes.$inferSelect;
export type NewMeetingTime = typeof MeetingTimes.$inferInsert;
export type EventPhoto = typeof EventPhotos.$inferSelect;
export type NewEventPhoto = typeof EventPhotos.$inferInsert;
export type AppSetting = typeof AppSettings.$inferSelect;
export type NewAppSetting = typeof AppSettings.$inferInsert;
export type UploadEvent = typeof UploadEvents.$inferSelect;
export type NewUploadEvent = typeof UploadEvents.$inferInsert;
export type RoomReservation = typeof RoomReservations.$inferSelect;
export type NewRoomReservation = typeof RoomReservations.$inferInsert;
// ==== Site-content CMS ====
// See apps/ieeeucfcom/docs/site-content/ARCHITECTURE.md.

// MediaAssets: one row per uploaded site file. Immutable — a replacement is a new
// asset, so its URL can be cached forever and old revisions stay renderable.
export const MediaAssets = pgTable('media_assets', {
	id: uuid('id').primaryKey().defaultRandom(),
	kind: mediaAssetKindEnum('kind').notNull(),
	storageKey: varchar('storage_key', { length: 512 }).notNull(),
	url: text('url').notNull(),
	contentType: varchar('content_type', { length: 100 }).notNull(),
	sizeBytes: integer('size_bytes').notNull(),
	width: integer('width'),
	height: integer('height'),
	checksumSha256: varchar('checksum_sha256', { length: 64 }),
	alt: text('alt'),
	sourceFilename: varchar('source_filename', { length: 255 }),
	uploadedByUserId: uuid('uploaded_by_user_id').references(() => Users.id, { onDelete: 'set null' }),
	scopeType: contentScopeTypeEnum('scope_type').notNull().default('global'),
	scopeId: uuid('scope_id'),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
	index('media_assets_idx_scope').on(table.scopeType, table.scopeId),
	index('media_assets_idx_created_at').on(table.createdAt),
]);

// SiteMediaSlots: which asset fills a named spot on a page. Slot definitions (label,
// kind, sizes, code default) live in @watts/core/site-media-slots; no row = default.
export const SiteMediaSlots = pgTable('site_media_slots', {
	slotKey: varchar('slot_key', { length: 96 }).primaryKey(),
	assetId: uuid('asset_id').references(() => MediaAssets.id, { onDelete: 'set null' }),
	updatedByUserId: uuid('updated_by_user_id').references(() => Users.id, { onDelete: 'set null' }),
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => sql`now()`),
});

// OfficerProfiles: the public officer roster (/about). Separate from Members so the
// website roster can differ from officer flags; a profile may be linked to a member,
// who can then submit edits to their own profile (reviewed).
export const OfficerProfiles = pgTable('officer_profiles', {
	id: uuid('id').primaryKey().defaultRandom(),
	memberId: uuid('member_id').references(() => Members.id, { onDelete: 'set null' }).unique(),
	displayName: varchar('display_name', { length: 255 }).notNull(),
	roleTitle: varchar('role_title', { length: 255 }).notNull(),
	group: officerGroupEnum('group').notNull().default('chair'),
	major: varchar('major', { length: 255 }),
	yearLabel: varchar('year_label', { length: 64 }),
	bio: text('bio'),
	linkedinUrl: varchar('linkedin_url', { length: 500 }),
	portraitAssetId: uuid('portrait_asset_id').references(() => MediaAssets.id, { onDelete: 'set null' }),
	sortOrder: integer('sort_order').notNull().default(0),
	active: boolean('active').notNull().default(true),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => sql`now()`),
}, (table) => [
	index('officer_profiles_idx_active_sort').on(table.active, table.group, table.sortOrder),
]);

export const pageRedirectTypeEnum = pgEnum('page_redirect_type_enum', ['event', 'project', 'link']);

// PageRedirects: addresses a public page used to have. When an event or project slug
// changes, the old one lands here so links already shared (Discord, flyers, QR codes)
// still reach the page. Rows are never deleted by the app.
export const PageRedirects = pgTable('page_redirects', {
	id: uuid('id').primaryKey().defaultRandom(),
	type: pageRedirectTypeEnum('type').notNull(),
	oldSlug: varchar('old_slug', { length: 64 }).notNull(),
	// events.id / projects.id. No FK: one column serves two tables, and a deleted
	// target just means the redirect resolves to "not found".
	targetId: uuid('target_id').notNull(),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
	unique('page_redirects_type_old_slug_unique').on(table.type, table.oldSlug),
	index('page_redirects_idx_target_id').on(table.targetId),
]);

// ShortLinks: officer-made short addresses (/go/<slug>) that redirect anywhere. QR codes
// encode the short address, so the destination can change after a flyer is printed.
// Never hard-deleted — an archived or expired link shows a "retired" page instead.
// Renamed slugs keep working through page_redirects (type 'link').
export const ShortLinks = pgTable('short_links', {
	id: uuid('id').primaryKey().defaultRandom(),
	slug: varchar('slug', { length: 64 }).notNull(),
	targetUrl: text('target_url').notNull(),
	title: varchar('title', { length: 120 }).notNull(),
	notes: text('notes'),
	// Who the link belongs to once its creator graduates, e.g. "Software committee".
	owner: varchar('owner', { length: 80 }),
	// Counted separately: the QR encodes ?s=qr. Known bots and link unfurlers aren't counted.
	qrScans: integer('qr_scans').notNull().default(0),
	linkClicks: integer('link_clicks').notNull().default(0),
	lastClickedAt: timestamp('last_clicked_at', { withTimezone: true }),
	active: boolean('active').notNull().default(true),
	expiresAt: timestamp('expires_at', { withTimezone: true }),
	createdByMemberId: uuid('created_by_member_id').references(() => Members.id, { onDelete: 'set null' }),
	updatedByMemberId: uuid('updated_by_member_id').references(() => Members.id, { onDelete: 'set null' }),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => sql`now()`),
}, (table) => [
	unique('short_links_slug_unique').on(table.slug),
	index('short_links_idx_created_by').on(table.createdByMemberId),
]);

// ShortLinkHistory: one row per changed field on a short link (destination, slug,
// archive…), so a retargeted printed QR can always be traced to who changed it.
export const ShortLinkHistory = pgTable('short_link_history', {
	id: uuid('id').primaryKey().defaultRandom(),
	linkId: uuid('link_id').notNull().references(() => ShortLinks.id, { onDelete: 'cascade' }),
	field: varchar('field', { length: 32 }).notNull(),
	oldValue: text('old_value'),
	newValue: text('new_value'),
	changedByMemberId: uuid('changed_by_member_id').references(() => Members.id, { onDelete: 'set null' }),
	changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
	index('short_link_history_idx_link').on(table.linkId, table.changedAt),
]);

// PageEditors: explicit per-page edit assignments (on top of chairs/leads, who can
// edit their own page implicitly). Deliberately NOT member_permissions — see ARCHITECTURE.md.
export const PageEditors = pgTable('page_editors', {
	id: uuid('id').primaryKey().defaultRandom(),
	scopeType: contentScopeTypeEnum('scope_type').notNull(),
	scopeId: uuid('scope_id').notNull(),
	memberId: uuid('member_id').notNull().references(() => Members.id, { onDelete: 'cascade' }),
	grantedByMemberId: uuid('granted_by_member_id').references(() => Members.id, { onDelete: 'set null' }),
	expiresAt: timestamp('expires_at', { withTimezone: true }),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
	unique('page_editors_scope_member_unique').on(table.scopeType, table.scopeId, table.memberId),
	index('page_editors_idx_member').on(table.memberId),
]);

// ContentRevisions: append-only history + review queue for every CMS edit. The live
// tables hold only the published state; a revision snapshot is the full editable
// payload for its entity. Restore = publish an old snapshot again as a new revision.
export const ContentRevisions = pgTable('content_revisions', {
	id: uuid('id').primaryKey().defaultRandom(),
	// officer_profile | sponsor | slot | committee_page | project_page
	entityType: varchar('entity_type', { length: 32 }).notNull(),
	// the row's uuid, or the slot key for slots
	entityId: varchar('entity_id', { length: 96 }).notNull(),
	snapshot: jsonb('snapshot').notNull(),
	status: contentRevisionStatusEnum('status').notNull(),
	authorMemberId: uuid('author_member_id').references(() => Members.id, { onDelete: 'set null' }),
	reviewerMemberId: uuid('reviewer_member_id').references(() => Members.id, { onDelete: 'set null' }),
	reviewNote: text('review_note'),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
}, (table) => [
	index('content_revisions_idx_entity').on(table.entityType, table.entityId, table.createdAt),
	index('content_revisions_idx_status').on(table.status),
]);

// ==== Merch store ====
// Officer-run shirt sales: a signed-in user requests sizes, an officer approves, marks
// paid (paid in person — no payment integration), then delivered. Every write in
// @watts/core/merch is ONE SQL statement (the prod neon-http driver has no
// interactive transactions), so the invariants below live in the database.

export const merchOrderStatusEnum = pgEnum('merch_order_status_enum', [
	'requested',
	'approved',
	'paid',
	'delivered',
	'denied', // closed by an officer
	'cancelled', // closed by the buyer (while requested) or an officer
]);

// MerchProducts: one sellable item (a shirt design). Hidden with active = false once it
// has orders — it can't be deleted then (merch_order_items → merch_variants restricts).
export const MerchProducts = pgTable('merch_products', {
	id: uuid('id').primaryKey().defaultRandom(),
	name: varchar('name', { length: 120 }).notNull(),
	description: text('description'),
	priceCents: integer('price_cents').notNull(),
	// Deprecated — the photos live in merch_product_images now. Kept (mirroring the first
	// photo) until the code that reads it is gone everywhere; drop in a later migration.
	imageAssetId: uuid('image_asset_id').references(() => MediaAssets.id, { onDelete: 'set null' }),
	active: boolean('active').notNull().default(true),
	sortOrder: integer('sort_order').notNull().default(0),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => sql`now()`),
}, (table) => [
	check('merch_products_price_check', sql`${table.priceCents} >= 0`),
]);

// MerchProductImages: a product's photos, in display order (the first is the cover).
// `label` is an optional caption shown with the photo, like "Front" or "Back".
export const MerchProductImages = pgTable('merch_product_images', {
	id: uuid('id').primaryKey().defaultRandom(),
	productId: uuid('product_id').notNull().references(() => MerchProducts.id, { onDelete: 'cascade' }),
	assetId: uuid('asset_id').notNull().references(() => MediaAssets.id, { onDelete: 'cascade' }),
	label: varchar('label', { length: 60 }),
	sortOrder: integer('sort_order').notNull().default(0),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
	unique('merch_product_images_product_asset_unique').on(table.productId, table.assetId),
]);

// MerchVariants: a size of a product. `stock` = units we have; `reserved` = units held by
// live orders (requested/approved/paid/delivered). Left = stock − reserved. The CHECK is
// what stops two simultaneous orders from overselling the last shirt.
export const MerchVariants = pgTable('merch_variants', {
	id: uuid('id').primaryKey().defaultRandom(),
	productId: uuid('product_id').notNull().references(() => MerchProducts.id, { onDelete: 'cascade' }),
	label: varchar('label', { length: 24 }).notNull(),
	stock: integer('stock').notNull().default(0),
	reserved: integer('reserved').notNull().default(0),
	sortOrder: integer('sort_order').notNull().default(0),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => sql`now()`),
}, (table) => [
	unique('merch_variants_product_label_unique').on(table.productId, table.label),
	check('merch_variants_reserved_check', sql`${table.reserved} >= 0 AND ${table.reserved} <= ${table.stock}`),
]);

// MerchOrders: one request from one signed-in account. Keyed on users (any signed-in
// account may order); memberId is filled in when the buyer has a member profile. The
// partial unique index allows one open order per person.
export const MerchOrders = pgTable('merch_orders', {
	id: uuid('id').primaryKey().defaultRandom(),
	userId: uuid('user_id').notNull().references(() => Users.id, { onDelete: 'cascade' }),
	memberId: uuid('member_id').references(() => Members.id, { onDelete: 'set null' }),
	buyerName: varchar('buyer_name', { length: 200 }),
	buyerEmail: varchar('buyer_email', { length: 320 }),
	status: merchOrderStatusEnum('status').notNull().default('requested'),
	totalCents: integer('total_cents').notNull(),
	note: text('note'),
	officerNote: text('officer_note'),
	approvedAt: timestamp('approved_at', { withTimezone: true }),
	approvedByMemberId: uuid('approved_by_member_id').references(() => Members.id, { onDelete: 'set null' }),
	paidAt: timestamp('paid_at', { withTimezone: true }),
	paidByMemberId: uuid('paid_by_member_id').references(() => Members.id, { onDelete: 'set null' }),
	deliveredAt: timestamp('delivered_at', { withTimezone: true }),
	deliveredByMemberId: uuid('delivered_by_member_id').references(() => Members.id, { onDelete: 'set null' }),
	closedAt: timestamp('closed_at', { withTimezone: true }),
	closedByMemberId: uuid('closed_by_member_id').references(() => Members.id, { onDelete: 'set null' }),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => sql`now()`),
}, (table) => [
	index('merch_orders_idx_status').on(table.status, table.createdAt),
	index('merch_orders_idx_user').on(table.userId),
	uniqueIndex('merch_orders_open_unique')
		.on(table.userId)
		.where(sql`${table.status} in ('requested', 'approved', 'paid')`),
]);

// MerchOrderItems: the sizes in an order. Name, size and price are copied at order time
// so catalog edits never rewrite past orders.
export const MerchOrderItems = pgTable('merch_order_items', {
	id: uuid('id').primaryKey().defaultRandom(),
	orderId: uuid('order_id').notNull().references(() => MerchOrders.id, { onDelete: 'cascade' }),
	variantId: uuid('variant_id').notNull().references(() => MerchVariants.id, { onDelete: 'restrict' }),
	productName: varchar('product_name', { length: 120 }).notNull(),
	variantLabel: varchar('variant_label', { length: 24 }).notNull(),
	quantity: integer('quantity').notNull(),
	unitPriceCents: integer('unit_price_cents').notNull(),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
	unique('merch_order_items_order_variant_unique').on(table.orderId, table.variantId),
	index('merch_order_items_idx_variant').on(table.variantId),
	check('merch_order_items_quantity_check', sql`${table.quantity} > 0`),
]);
