CREATE TABLE "ai_credit_reservations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account" text NOT NULL,
	"day" date NOT NULL,
	"micro" bigint NOT NULL,
	"settled_micro" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_credits" (
	"account" text PRIMARY KEY NOT NULL,
	"day" date NOT NULL,
	"daily_micro" bigint NOT NULL,
	"total_micro" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_credit_reservations" ADD CONSTRAINT "ai_credit_reservations_account_ai_credits_account_fk" FOREIGN KEY ("account") REFERENCES "public"."ai_credits"("account") ON DELETE cascade ON UPDATE no action;