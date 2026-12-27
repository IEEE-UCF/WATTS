CREATE TABLE "event_series" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"recurrence" jsonb NOT NULL,
	"start_time" timestamp with time zone NOT NULL,
	"end_time" timestamp with time zone,
	"time_zone" varchar(64) DEFAULT 'America/New_York' NOT NULL,
	"all_day" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"google_calendar_event_id" varchar(256),
	"materialized_until" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "series_id" uuid;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "original_start_time" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "series_override" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "event_series_idx_google_calendar_event_id" ON "event_series" USING btree ("google_calendar_event_id" text_ops);--> statement-breakpoint
CREATE INDEX "event_series_idx_materialized_until" ON "event_series" USING btree ("materialized_until" timestamptz_ops);--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_series_id_event_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."event_series"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "events_idx_series" ON "events" USING btree ("series_id" uuid_ops,"original_start_time" timestamptz_ops);