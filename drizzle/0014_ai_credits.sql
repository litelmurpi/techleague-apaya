CREATE TABLE "ai_credits" (
	"account" text PRIMARY KEY NOT NULL,
	"day" date NOT NULL,
	"daily_micro" bigint NOT NULL,
	"total_micro" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
