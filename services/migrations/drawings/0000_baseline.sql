CREATE COLLATION "public"."plant_ci" (provider = icu, locale = 'und-u-ks-level1', deterministic = false);
--> statement-breakpoint
CREATE TABLE "approval_actions" (
	"id" varchar(36) COLLATE "public"."plant_ci" PRIMARY KEY NOT NULL,
	"revision_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"drawing_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"cycle" integer NOT NULL,
	"level" integer NOT NULL,
	"decision" varchar(12) COLLATE "public"."plant_ci" NOT NULL,
	"note" varchar(1000) COLLATE "public"."plant_ci" DEFAULT '' NOT NULL,
	"actor_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"actor_name" varchar(100) COLLATE "public"."plant_ci" NOT NULL,
	"actor_role" varchar(16) COLLATE "public"."plant_ci" NOT NULL,
	"reviewed_file_id" varchar(36) COLLATE "public"."plant_ci",
	"created_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "revision_approval_steps" (
	"id" varchar(36) COLLATE "public"."plant_ci" PRIMARY KEY NOT NULL,
	"revision_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"level" integer NOT NULL,
	"assignee_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"assignee_name" varchar(100) COLLATE "public"."plant_ci" NOT NULL,
	"assigned_by_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"assigned_by_name" varchar(100) COLLATE "public"."plant_ci" NOT NULL,
	"assigned_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "drawing_audit" (
	"id" varchar(36) COLLATE "public"."plant_ci" PRIMARY KEY NOT NULL,
	"actor_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"actor_name" varchar(100) COLLATE "public"."plant_ci" NOT NULL,
	"action" varchar(64) COLLATE "public"."plant_ci" NOT NULL,
	"target_type" varchar(16) COLLATE "public"."plant_ci" NOT NULL,
	"target_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"drawing_id" varchar(36) COLLATE "public"."plant_ci",
	"details" text COLLATE "public"."plant_ci" NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "disciplines" (
	"id" varchar(36) COLLATE "public"."plant_ci" PRIMARY KEY NOT NULL,
	"name" varchar(100) COLLATE "public"."plant_ci" NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "drawing_hacs" (
	"drawing_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"hac" varchar(40) COLLATE "public"."plant_ci" NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "drawing_hacs_drawing_id_hac_pk" PRIMARY KEY("drawing_id","hac")
);
--> statement-breakpoint
CREATE TABLE "drawings" (
	"id" varchar(36) COLLATE "public"."plant_ci" PRIMARY KEY NOT NULL,
	"number" varchar(100) COLLATE "public"."plant_ci",
	"title" varchar(255) COLLATE "public"."plant_ci",
	"hac" varchar(40) COLLATE "public"."plant_ci" NOT NULL,
	"discipline_id" varchar(36) COLLATE "public"."plant_ci",
	"description" text COLLATE "public"."plant_ci" NOT NULL,
	"owner_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"owner_name" varchar(100) COLLATE "public"."plant_ci" NOT NULL,
	"uploader_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"uploader_name" varchar(100) COLLATE "public"."plant_ci" NOT NULL,
	"source" varchar(12) COLLATE "public"."plant_ci" NOT NULL,
	"legacy_note" text COLLATE "public"."plant_ci",
	"current_revision_id" varchar(36) COLLATE "public"."plant_ci",
	"released_revision_id" varchar(36) COLLATE "public"."plant_ci",
	"work_status" varchar(24) COLLATE "public"."plant_ci" NOT NULL,
	"ever_submitted" boolean DEFAULT false NOT NULL,
	"request_id" varchar(36) COLLATE "public"."plant_ci",
	"released_at" timestamp (3) with time zone,
	"voided_at" timestamp (3) with time zone,
	"void_reason" varchar(500) COLLATE "public"."plant_ci",
	"voided_by_id" varchar(36) COLLATE "public"."plant_ci",
	"voided_by_name" varchar(100) COLLATE "public"."plant_ci",
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL,
	"number_active" varchar(100) COLLATE "public"."plant_ci" GENERATED ALWAYS AS ((case when "voided_at" is null then "number" end)) STORED
);
--> statement-breakpoint
CREATE TABLE "drawing_files" (
	"id" varchar(36) COLLATE "public"."plant_ci" PRIMARY KEY NOT NULL,
	"kind" varchar(8) COLLATE "public"."plant_ci" NOT NULL,
	"purpose" varchar(16) COLLATE "public"."plant_ci",
	"storage_key" varchar(200) COLLATE "public"."plant_ci" NOT NULL,
	"original_name" varchar(200) COLLATE "public"."plant_ci" NOT NULL,
	"mime" varchar(64) COLLATE "public"."plant_ci" NOT NULL,
	"size" bigint NOT NULL,
	"sha256" char(64) NOT NULL,
	"page_count" integer,
	"thumb_storage_key" varchar(200) COLLATE "public"."plant_ci",
	"thumb_size" bigint,
	"thumb_sha256" char(64),
	"status" varchar(12) COLLATE "public"."plant_ci" NOT NULL,
	"owner_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"owner_name" varchar(100) COLLATE "public"."plant_ci" NOT NULL,
	"parent_type" varchar(16) COLLATE "public"."plant_ci",
	"parent_id" varchar(36) COLLATE "public"."plant_ci",
	"created_at" timestamp (3) with time zone NOT NULL,
	"attached_at" timestamp (3) with time zone,
	"orphaned_at" timestamp (3) with time zone,
	CONSTRAINT "drawing_files_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "drawing_files_thumb_storage_key_unique" UNIQUE("thumb_storage_key")
);
--> statement-breakpoint
CREATE TABLE "drawing_idempotency" (
	"id" varchar(36) COLLATE "public"."plant_ci" PRIMARY KEY NOT NULL,
	"actor_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"request_key" varchar(128) COLLATE "public"."plant_ci" NOT NULL,
	"payload_hash" char(64) NOT NULL,
	"action" varchar(64) COLLATE "public"."plant_ci" NOT NULL,
	"target_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"status" integer NOT NULL,
	"response" text COLLATE "public"."plant_ci" NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "drawing_notifications" (
	"id" varchar(36) COLLATE "public"."plant_ci" PRIMARY KEY NOT NULL,
	"recipient_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"kind" varchar(40) COLLATE "public"."plant_ci" NOT NULL,
	"title" varchar(200) COLLATE "public"."plant_ci" NOT NULL,
	"body" varchar(500) COLLATE "public"."plant_ci" NOT NULL,
	"href" varchar(300) COLLATE "public"."plant_ci" NOT NULL,
	"source_key" varchar(191) COLLATE "public"."plant_ci" NOT NULL,
	"read_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "drawing_notifications_source_key_unique" UNIQUE("source_key")
);
--> statement-breakpoint
CREATE TABLE "drawing_requests" (
	"id" varchar(36) COLLATE "public"."plant_ci" PRIMARY KEY NOT NULL,
	"number" varchar(20) COLLATE "public"."plant_ci" NOT NULL,
	"requester_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"requester_name" varchar(100) COLLATE "public"."plant_ci" NOT NULL,
	"hac" varchar(40) COLLATE "public"."plant_ci" NOT NULL,
	"description" text COLLATE "public"."plant_ci" NOT NULL,
	"purpose" varchar(1000) COLLATE "public"."plant_ci" NOT NULL,
	"status" varchar(32) COLLATE "public"."plant_ci" NOT NULL,
	"reviewer_id" varchar(36) COLLATE "public"."plant_ci",
	"reviewer_name" varchar(100) COLLATE "public"."plant_ci",
	"review_note" varchar(1000) COLLATE "public"."plant_ci" DEFAULT '' NOT NULL,
	"drafter_id" varchar(36) COLLATE "public"."plant_ci",
	"drafter_name" varchar(100) COLLATE "public"."plant_ci",
	"drafter_note" varchar(1000) COLLATE "public"."plant_ci" DEFAULT '' NOT NULL,
	"drawing_id" varchar(36) COLLATE "public"."plant_ci",
	"close_reason" varchar(500) COLLATE "public"."plant_ci",
	"closed_at" timestamp (3) with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "drawing_requests_number_unique" UNIQUE("number")
);
--> statement-breakpoint
CREATE TABLE "drawing_revisions" (
	"id" varchar(36) COLLATE "public"."plant_ci" PRIMARY KEY NOT NULL,
	"drawing_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"revision_no" varchar(20) COLLATE "public"."plant_ci" NOT NULL,
	"status" varchar(24) COLLATE "public"."plant_ci" NOT NULL,
	"cycle" integer DEFAULT 0 NOT NULL,
	"working_file_id" varchar(36) COLLATE "public"."plant_ci",
	"issued_file_id" varchar(36) COLLATE "public"."plant_ci",
	"change_note" varchar(1000) COLLATE "public"."plant_ci" DEFAULT '' NOT NULL,
	"created_by_id" varchar(36) COLLATE "public"."plant_ci" NOT NULL,
	"created_by_name" varchar(100) COLLATE "public"."plant_ci" NOT NULL,
	"submitted_by_id" varchar(36) COLLATE "public"."plant_ci",
	"submitted_by_name" varchar(100) COLLATE "public"."plant_ci",
	"submitted_at" timestamp (3) with time zone,
	"completed_at" timestamp (3) with time zone,
	"obsolete_at" timestamp (3) with time zone,
	"cancelled_at" timestamp (3) with time zone,
	"cancel_reason" varchar(500) COLLATE "public"."plant_ci",
	"cancelled_by_id" varchar(36) COLLATE "public"."plant_ci",
	"cancelled_by_name" varchar(100) COLLATE "public"."plant_ci",
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL,
	"revision_active" varchar(20) COLLATE "public"."plant_ci" GENERATED ALWAYS AS ((case when "status" <> 'cancelled' then "revision_no" end)) STORED
);
--> statement-breakpoint
CREATE TABLE "drawing_sequences" (
	"kind" varchar(16) COLLATE "public"."plant_ci" NOT NULL,
	"year" integer NOT NULL,
	"last_value" integer NOT NULL,
	CONSTRAINT "drawing_sequences_kind_year_pk" PRIMARY KEY("kind","year")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "approval_actions_cycle_level_uq" ON "approval_actions" USING btree ("revision_id","cycle","level");--> statement-breakpoint
CREATE INDEX "approval_actions_drawing_idx" ON "approval_actions" USING btree ("drawing_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "revision_approval_steps_level_uq" ON "revision_approval_steps" USING btree ("revision_id","level");--> statement-breakpoint
CREATE INDEX "revision_approval_steps_assignee_idx" ON "revision_approval_steps" USING btree ("assignee_id","level");--> statement-breakpoint
CREATE INDEX "drawing_audit_time_idx" ON "drawing_audit" USING btree ("created_at","id");--> statement-breakpoint
CREATE INDEX "drawing_audit_drawing_idx" ON "drawing_audit" USING btree ("drawing_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "disciplines_name_uq" ON "disciplines" USING btree ("name");--> statement-breakpoint
CREATE INDEX "drawing_hacs_hac_idx" ON "drawing_hacs" USING btree ("hac");--> statement-breakpoint
CREATE UNIQUE INDEX "drawings_number_active_uq" ON "drawings" USING btree ("number_active");--> statement-breakpoint
CREATE INDEX "drawings_status_time_idx" ON "drawings" USING btree ("work_status","updated_at");--> statement-breakpoint
CREATE INDEX "drawings_released_idx" ON "drawings" USING btree ("released_at","id");--> statement-breakpoint
CREATE INDEX "drawings_updated_idx" ON "drawings" USING btree ("updated_at","id");--> statement-breakpoint
CREATE INDEX "drawings_owner_idx" ON "drawings" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "drawings_hac_idx" ON "drawings" USING btree ("hac");--> statement-breakpoint
CREATE INDEX "drawing_files_status_time_idx" ON "drawing_files" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "drawing_files_owner_idx" ON "drawing_files" USING btree ("owner_id","created_at");--> statement-breakpoint
CREATE INDEX "drawing_files_parent_idx" ON "drawing_files" USING btree ("parent_type","parent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "drawing_idempotency_actor_key_uq" ON "drawing_idempotency" USING btree ("actor_id","request_key");--> statement-breakpoint
CREATE INDEX "drawing_notifications_recipient_idx" ON "drawing_notifications" USING btree ("recipient_id","created_at");--> statement-breakpoint
CREATE INDEX "drawing_requests_status_idx" ON "drawing_requests" USING btree ("status","updated_at");--> statement-breakpoint
CREATE INDEX "drawing_requests_requester_idx" ON "drawing_requests" USING btree ("requester_id","created_at");--> statement-breakpoint
CREATE INDEX "drawing_requests_drafter_idx" ON "drawing_requests" USING btree ("drafter_id","status");--> statement-breakpoint
CREATE INDEX "drawing_requests_drawing_idx" ON "drawing_requests" USING btree ("drawing_id");--> statement-breakpoint
CREATE UNIQUE INDEX "drawing_revisions_no_uq" ON "drawing_revisions" USING btree ("drawing_id","revision_active");--> statement-breakpoint
CREATE INDEX "drawing_revisions_drawing_idx" ON "drawing_revisions" USING btree ("drawing_id","created_at");--> statement-breakpoint
CREATE INDEX "drawing_revisions_status_idx" ON "drawing_revisions" USING btree ("status","updated_at");