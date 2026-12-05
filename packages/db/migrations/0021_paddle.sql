-- Payments moved from Stripe to Paddle: provider-neutral names, data kept.
ALTER TABLE "workspaces" RENAME COLUMN "stripe_customer_id" TO "billing_customer_id";--> statement-breakpoint
ALTER TABLE "workspaces" RENAME COLUMN "stripe_subscription_id" TO "billing_subscription_id";--> statement-breakpoint
ALTER TABLE "stripe_events" RENAME TO "billing_events";
