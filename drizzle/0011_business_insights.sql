CREATE TABLE "business_insights" (
	"id" text PRIMARY KEY NOT NULL,
	"outlet_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" text NOT NULL,
	"period_start" date NOT NULL,
	"period_end_exclusive" date NOT NULL,
	"metric_version" text NOT NULL,
	"revision" integer NOT NULL,
	"status" text NOT NULL,
	"method" text NOT NULL,
	"value_json" jsonb,
	"unit" text NOT NULL,
	"sample_count" integer NOT NULL,
	"coverage" double precision NOT NULL,
	"source_kind" text NOT NULL,
	"source_refs" jsonb NOT NULL,
	"source_hash" text NOT NULL,
	"as_of" timestamp with time zone NOT NULL,
	"supersedes_id" text,
	"stale_by" jsonb,
	"producer_run_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "stock_episodes" ADD COLUMN "closed_available_base_unit" numeric(14, 4);--> statement-breakpoint
ALTER TABLE "stock_episodes" ADD COLUMN "closed_threshold_base_unit" numeric(14, 4);--> statement-breakpoint
ALTER TABLE "business_insights" ADD CONSTRAINT "business_insights_outlet_id_outlets_id_fk" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "business_insights_revision_unique" ON "business_insights" USING btree ("outlet_id","kind","subject_type","subject_id","metric_version","period_start","period_end_exclusive","revision");--> statement-breakpoint
CREATE UNIQUE INDEX "business_insights_current_unique" ON "business_insights" USING btree ("outlet_id","kind","subject_type","subject_id","metric_version") WHERE "business_insights"."status" in ('CURRENT', 'INSUFFICIENT_DATA');