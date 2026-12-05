CREATE TABLE "app_secrets" (
	"name" text PRIMARY KEY NOT NULL,
	"value_enc" text NOT NULL,
	"preview" text NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "admin_sessions" ADD COLUMN "keys_unlock_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "admin_sessions" ADD COLUMN "keys_nonce" text;--> statement-breakpoint
ALTER TABLE "admin_sessions" ADD COLUMN "keys_nonce_until" timestamp with time zone;