CREATE TABLE "custom_automation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"automation_id" uuid NOT NULL,
	"slot_at" timestamp with time zone,
	"status" text NOT NULL,
	"summary" text NOT NULL,
	"draft_ids_json" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "custom_automations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"outlet_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"cadence" text NOT NULL,
	"days_json" jsonb,
	"run_at" text NOT NULL,
	"offer_id" uuid,
	"target_qty" integer,
	"price_idr" integer,
	"note" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"next_due_at" timestamp with time zone NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "custom_automation_runs" ADD CONSTRAINT "custom_automation_runs_automation_id_custom_automations_id_fk" FOREIGN KEY ("automation_id") REFERENCES "public"."custom_automations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_automations" ADD CONSTRAINT "custom_automations_outlet_id_outlets_id_fk" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_automations" ADD CONSTRAINT "custom_automations_offer_id_catalog_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."catalog_offers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "custom_automation_runs_slot_unique" ON "custom_automation_runs" USING btree ("automation_id","slot_at");--> statement-breakpoint
CREATE INDEX "custom_automation_runs_created_idx" ON "custom_automation_runs" USING btree ("automation_id","created_at");--> statement-breakpoint
CREATE INDEX "custom_automations_outlet_idx" ON "custom_automations" USING btree ("outlet_id");--> statement-breakpoint
CREATE INDEX "custom_automations_due_idx" ON "custom_automations" USING btree ("enabled","next_due_at");