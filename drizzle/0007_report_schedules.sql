CREATE TABLE "automations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"outlet_id" uuid NOT NULL,
	"job_type" text NOT NULL,
	"run_at" text NOT NULL,
	"enabled" boolean NOT NULL,
	"next_due_at" timestamp with time zone NOT NULL,
	"last_run_at" timestamp with time zone,
	"last_result" text,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"outlet_id" uuid NOT NULL,
	"job_type" text NOT NULL,
	"period_start" date NOT NULL,
	"period_end_exclusive" date NOT NULL,
	"revision" integer NOT NULL,
	"trigger" text NOT NULL,
	"metrics_json" jsonb NOT NULL,
	"job_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "automations" ADD CONSTRAINT "automations_outlet_id_outlets_id_fk" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_outlet_id_outlets_id_fk" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "automations_outlet_type_unique" ON "automations" USING btree ("outlet_id","job_type");--> statement-breakpoint
CREATE INDEX "automations_due_idx" ON "automations" USING btree ("enabled","next_due_at");--> statement-breakpoint
CREATE UNIQUE INDEX "reports_period_revision_unique" ON "reports" USING btree ("outlet_id","job_type","period_start","revision");--> statement-breakpoint
-- Outlets from before this migration get both schedules switched off; the next run is planned when the owner turns one on.
INSERT INTO "automations" ("outlet_id", "job_type", "run_at", "enabled", "next_due_at")
SELECT "outlets"."id", "types"."job_type", '07:00', false, now() FROM "outlets" CROSS JOIN (VALUES ('DAILY_REPORT'), ('MONTHLY_REPORT')) AS "types"("job_type");
