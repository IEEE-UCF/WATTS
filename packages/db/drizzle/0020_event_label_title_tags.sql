ALTER TABLE "event_labels" ADD COLUMN "title_tag" varchar(24);--> statement-breakpoint
-- Backfill short tags for the chapter's seeded categories. "Other" stays untagged;
-- staff can set or clear any tag in /admin/events → Categories.
UPDATE "event_labels" SET "title_tag" = CASE "slug"
	WHEN 'gbm' THEN 'GBM'
	WHEN 'workshop' THEN 'Workshop'
	WHEN 'social' THEN 'Social'
	WHEN 'pro-dev' THEN 'Pro Dev'
	WHEN 'service' THEN 'Service'
END
WHERE "title_tag" IS NULL AND "slug" IN ('gbm', 'workshop', 'social', 'pro-dev', 'service');
