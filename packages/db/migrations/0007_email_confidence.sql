CREATE TABLE "finder_stats" (
	"source" text PRIMARY KEY NOT NULL,
	"found" integer DEFAULT 0 NOT NULL,
	"sent" integer DEFAULT 0 NOT NULL,
	"bounced" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "email_confidence" text;--> statement-breakpoint
ALTER TABLE "usage" ADD COLUMN "paid_lookups" integer DEFAULT 0 NOT NULL;