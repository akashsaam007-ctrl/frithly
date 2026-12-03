CREATE TABLE "exclusions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"domain" text NOT NULL,
	"reason" text DEFAULT 'excluded' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "orgs" (
	"domain" text PRIMARY KEY NOT NULL,
	"name" text,
	"summary" text,
	"industry" text,
	"model" text,
	"size" text,
	"country" text,
	"tech" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"ats" jsonb,
	"canonical" text,
	"site_ok" boolean,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "fit" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "fit_reasons" text;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "fit_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "tier" text DEFAULT 'warm' NOT NULL;--> statement-breakpoint
ALTER TABLE "companies" ADD COLUMN "discovered_via" text;--> statement-breakpoint
ALTER TABLE "exclusions" ADD CONSTRAINT "exclusions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "excl_ws_domain" ON "exclusions" USING btree ("workspace_id","domain");