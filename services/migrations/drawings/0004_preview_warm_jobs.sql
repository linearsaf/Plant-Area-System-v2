CREATE TABLE IF NOT EXISTS "preview_warm_jobs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"sha256" char(64) NOT NULL,
	"storage_key" varchar(200) COLLATE "C" NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "preview_warm_jobs_sha256_uq" ON "preview_warm_jobs" USING btree ("sha256");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "preview_warm_jobs_next_idx" ON "preview_warm_jobs" USING btree ("next_attempt_at", "id");
