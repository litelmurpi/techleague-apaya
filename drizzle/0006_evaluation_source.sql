ALTER TABLE "campaign_evaluations" ADD COLUMN "source" text DEFAULT 'MANUAL' NOT NULL;--> statement-breakpoint
ALTER TABLE "campaign_evaluations" ADD COLUMN "pos_units" integer DEFAULT 0 NOT NULL;