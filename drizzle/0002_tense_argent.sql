ALTER TABLE "calendars" ADD COLUMN "feed_url" text;--> statement-breakpoint
ALTER TABLE "calendars" ADD COLUMN "writable" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "invited" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "is_work" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "settings" ADD COLUMN "work_email" text;--> statement-breakpoint
ALTER TABLE "task_blocks" ADD COLUMN "invited" boolean DEFAULT false NOT NULL;