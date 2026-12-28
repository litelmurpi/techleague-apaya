CREATE TABLE "job_artifacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"artifact_key" text NOT NULL,
	"artifact_type" text NOT NULL,
	"content_json" jsonb NOT NULL,
	"source_refs" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"job_type" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"policy_version" text NOT NULL,
	"state" text DEFAULT 'QUEUED' NOT NULL,
	"payload_json" jsonb NOT NULL,
	"allowed_actions" jsonb NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer NOT NULL,
	"next_attempt_at" timestamp with time zone NOT NULL,
	"lease_token" text,
	"lease_until" timestamp with time zone,
	"result_refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stock_episodes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"outlet_id" uuid NOT NULL,
	"inventory_item_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"available_base_unit" numeric(14, 4) NOT NULL,
	"required_base_unit" numeric(14, 4) NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"opened_by_event_id" uuid,
	"closed_by_event_id" uuid
);
--> statement-breakpoint
ALTER TABLE "job_artifacts" ADD CONSTRAINT "job_artifacts_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_artifacts" ADD CONSTRAINT "job_artifacts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_artifacts" ADD CONSTRAINT "job_artifacts_outlet_id_outlets_id_fk" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_outlet_id_outlets_id_fk" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_episodes" ADD CONSTRAINT "stock_episodes_outlet_id_outlets_id_fk" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_episodes" ADD CONSTRAINT "stock_episodes_inventory_item_id_inventory_items_id_fk" FOREIGN KEY ("inventory_item_id") REFERENCES "public"."inventory_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_episodes" ADD CONSTRAINT "stock_episodes_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_episodes" ADD CONSTRAINT "stock_episodes_opened_by_event_id_business_events_id_fk" FOREIGN KEY ("opened_by_event_id") REFERENCES "public"."business_events"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_episodes" ADD CONSTRAINT "stock_episodes_closed_by_event_id_business_events_id_fk" FOREIGN KEY ("closed_by_event_id") REFERENCES "public"."business_events"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "job_artifacts_outlet_key_unique" ON "job_artifacts" USING btree ("outlet_id","artifact_key");--> statement-breakpoint
CREATE UNIQUE INDEX "jobs_outlet_dedupe_unique" ON "jobs" USING btree ("outlet_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "jobs_state_due_idx" ON "jobs" USING btree ("state","next_attempt_at");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_episodes_open_item_unique" ON "stock_episodes" USING btree ("inventory_item_id") WHERE "stock_episodes"."status" = 'OPEN';--> statement-breakpoint
CREATE INDEX "stock_episodes_outlet_idx" ON "stock_episodes" USING btree ("outlet_id","opened_at");