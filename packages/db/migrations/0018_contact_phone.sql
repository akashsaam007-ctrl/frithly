ALTER TABLE "contacts" ADD COLUMN "phone_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "phone_source" text;