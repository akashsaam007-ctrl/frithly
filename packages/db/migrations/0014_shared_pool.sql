CREATE TABLE "fetch_cache" (
	"key" text PRIMARY KEY NOT NULL,
	"payload" jsonb NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "orgs" ADD COLUMN "source" text;--> statement-breakpoint
ALTER TABLE "orgs" ADD COLUMN "funded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orgs" ADD COLUMN "funding_amount" integer;--> statement-breakpoint
ALTER TABLE "orgs" ADD COLUMN "funding_url" text;--> statement-breakpoint
ALTER TABLE "orgs" ADD COLUMN "last_seen" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orgs" ADD COLUMN "status" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "orgs" ADD COLUMN "retired_reason" text;--> statement-breakpoint
ALTER TABLE "orgs" ADD COLUMN "is_agency" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "orgs" ADD COLUMN "fail_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "orgs_pool" ON "orgs" USING btree ("status","funded_at");