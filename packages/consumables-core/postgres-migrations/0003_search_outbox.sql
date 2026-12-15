CREATE TABLE IF NOT EXISTS "search_outbox" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"entity_type" varchar(32) NOT NULL,
	"entity_id" varchar(36) NOT NULL,
	"op" varchar(10) NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "consumables_search_outbox_next_idx" ON "search_outbox" USING btree ("next_attempt_at", "id");
