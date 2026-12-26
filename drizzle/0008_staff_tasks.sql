CREATE TABLE "staff_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"outlet_id" uuid NOT NULL,
	"title" text NOT NULL,
	"inventory_item_id" uuid,
	"episode_id" uuid,
	"created_by" uuid,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"note" text,
	"observed_base_unit" numeric(14, 4),
	"recorded_base_unit" numeric(14, 4),
	"completed_by" uuid,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "staff_tasks" ADD CONSTRAINT "staff_tasks_outlet_id_outlets_id_fk" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_tasks" ADD CONSTRAINT "staff_tasks_inventory_item_id_inventory_items_id_fk" FOREIGN KEY ("inventory_item_id") REFERENCES "public"."inventory_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_tasks" ADD CONSTRAINT "staff_tasks_episode_id_stock_episodes_id_fk" FOREIGN KEY ("episode_id") REFERENCES "public"."stock_episodes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "staff_tasks_outlet_idx" ON "staff_tasks" USING btree ("outlet_id","status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "staff_tasks_open_check_unique" ON "staff_tasks" USING btree ("inventory_item_id") WHERE "staff_tasks"."status" = 'OPEN' and "staff_tasks"."created_by" is null;