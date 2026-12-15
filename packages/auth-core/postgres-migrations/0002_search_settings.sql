CREATE TABLE IF NOT EXISTS "search_settings" (
	"id" varchar(32) COLLATE "C" PRIMARY KEY NOT NULL,
	"config" text COLLATE "C" NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by_id" varchar(36) COLLATE "C" NOT NULL,
	"updated_by_name" varchar(100) COLLATE "public"."plant_ci" NOT NULL,
	"updated_at" timestamp(3) with time zone NOT NULL
);
