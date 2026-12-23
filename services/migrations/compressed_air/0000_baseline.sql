CREATE TABLE "cas_areas" (
	"id" varchar(32) PRIMARY KEY NOT NULL,
	"label" varchar(80) NOT NULL,
	"sec_prefix" varchar(8) NOT NULL,
	"line" integer,
	"sort_order" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cas_audit" (
	"id" varchar(36) PRIMARY KEY NOT NULL,
	"actor_id" varchar(36) NOT NULL,
	"actor_name" varchar(100) NOT NULL,
	"action" varchar(64) NOT NULL,
	"target_type" varchar(16) NOT NULL,
	"target_id" varchar(36) NOT NULL,
	"area_id" varchar(32),
	"details" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cas_breakdown_updates" (
	"id" varchar(36) PRIMARY KEY NOT NULL,
	"breakdown_id" varchar(36) NOT NULL,
	"note" text NOT NULL,
	"pic" varchar(100),
	"actor_id" varchar(36) NOT NULL,
	"actor_name" varchar(100) NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cas_breakdowns" (
	"id" varchar(36) PRIMARY KEY NOT NULL,
	"equipment_id" varchar(36) NOT NULL,
	"area_id" varchar(32) NOT NULL,
	"started_at" timestamp (3) with time zone NOT NULL,
	"ended_at" timestamp (3) with time zone,
	"reason" text NOT NULL,
	"pic" varchar(100) NOT NULL,
	"action" text,
	"remarks" text,
	"resolution_action" text,
	"resolved_by" varchar(100),
	"opened_session_id" varchar(36) NOT NULL,
	"closed_session_id" varchar(36),
	"opened_by_id" varchar(36) NOT NULL,
	"opened_by_name" varchar(100) NOT NULL,
	"closed_by_id" varchar(36),
	"closed_by_name" varchar(100),
	"active_key" varchar(36),
	"import_batch_id" varchar(36),
	"end_estimated" boolean DEFAULT false NOT NULL,
	"version" integer NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cas_equipment" (
	"id" varchar(36) PRIMARY KEY NOT NULL,
	"area_id" varchar(32) NOT NULL,
	"sec" varchar(24) NOT NULL,
	"display_sec" varchar(24) NOT NULL,
	"kind" varchar(12) NOT NULL,
	"name" varchar(120),
	"manufacturer" varchar(120),
	"model" varchar(120),
	"serial" varchar(120),
	"installed_on" date,
	"commissioned_on" date,
	"specs" text,
	"host_asset_id" varchar(64),
	"effective_from" date NOT NULL,
	"retired_on" date,
	"sort_order" integer NOT NULL,
	"version" integer NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cas_idempotency" (
	"id" varchar(36) PRIMARY KEY NOT NULL,
	"actor_id" varchar(36) NOT NULL,
	"request_key" varchar(128) NOT NULL,
	"payload_hash" char(64) NOT NULL,
	"action" varchar(64) NOT NULL,
	"target_id" varchar(36) NOT NULL,
	"status" integer NOT NULL,
	"response" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cas_import_batches" (
	"id" varchar(36) PRIMARY KEY NOT NULL,
	"filename" varchar(200) NOT NULL,
	"sha256" char(64) NOT NULL,
	"active_hash" char(64),
	"content" text NOT NULL,
	"status" varchar(12) NOT NULL,
	"summary" text NOT NULL,
	"reason" text,
	"created_by_id" varchar(36) NOT NULL,
	"created_by_name" varchar(100) NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"committed_at" timestamp (3) with time zone,
	"closed_at" timestamp (3) with time zone,
	"version" integer NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cas_import_rows" (
	"id" varchar(36) PRIMARY KEY NOT NULL,
	"batch_id" varchar(36) NOT NULL,
	"row_no" integer NOT NULL,
	"raw" text NOT NULL,
	"disposition" varchar(12) NOT NULL,
	"issues" text NOT NULL,
	"equipment_id" varchar(36),
	"business_date" date,
	"session_id" varchar(36)
);
--> statement-breakpoint
CREATE TABLE "cas_meter_events" (
	"id" varchar(36) PRIMARY KEY NOT NULL,
	"equipment_id" varchar(36) NOT NULL,
	"type" varchar(12) NOT NULL,
	"occurred_at" timestamp (3) with time zone NOT NULL,
	"meter_before" numeric(12, 3),
	"meter_after" numeric(12, 3) NOT NULL,
	"notes" text NOT NULL,
	"created_by_id" varchar(36) NOT NULL,
	"created_by_name" varchar(100) NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cas_readings" (
	"id" varchar(36) PRIMARY KEY NOT NULL,
	"session_id" varchar(36) NOT NULL,
	"revision" integer NOT NULL,
	"equipment_id" varchar(36) NOT NULL,
	"kind" varchar(12) NOT NULL,
	"status" varchar(12),
	"pressure_bar" numeric(10, 3),
	"element_outlet_c" numeric(10, 3),
	"output_c" numeric(10, 3),
	"running_hours" numeric(12, 3),
	"pdp_c" numeric(10, 3),
	"inlet_c" numeric(10, 3),
	"outlet_c" numeric(10, 3),
	"condensate" varchar(8),
	"remarks" text,
	"breakdown_id" varchar(36),
	"measured_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cas_relationships" (
	"id" varchar(36) PRIMARY KEY NOT NULL,
	"compressor_id" varchar(36) NOT NULL,
	"dryer_id" varchar(36) NOT NULL,
	"effective_from" date NOT NULL,
	"ended_on" date,
	"active_key" varchar(73),
	"created_by_id" varchar(36) NOT NULL,
	"created_by_name" varchar(100) NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cas_session_revisions" (
	"id" varchar(36) PRIMARY KEY NOT NULL,
	"session_id" varchar(36) NOT NULL,
	"revision" integer NOT NULL,
	"measured_at" timestamp (3) with time zone NOT NULL,
	"submitted_at" timestamp (3) with time zone NOT NULL,
	"submitted_by_id" varchar(36) NOT NULL,
	"submitted_by_name" varchar(100) NOT NULL,
	"raw_mill" varchar(4),
	"cooling_tower" varchar(4),
	"flow" numeric(10, 3),
	"reason" text
);
--> statement-breakpoint
CREATE TABLE "cas_sessions" (
	"id" varchar(36) PRIMARY KEY NOT NULL,
	"area_id" varchar(32) NOT NULL,
	"business_date" date NOT NULL,
	"status" varchar(12) NOT NULL,
	"owner_id" varchar(36) NOT NULL,
	"owner_name" varchar(100) NOT NULL,
	"draft" text,
	"current_revision" integer,
	"version" integer NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL,
	"submitted_at" timestamp (3) with time zone,
	"import_batch_id" varchar(36)
);
--> statement-breakpoint
CREATE TABLE "cas_thresholds" (
	"id" varchar(36) PRIMARY KEY NOT NULL,
	"scope_type" varchar(12) NOT NULL,
	"scope_id" varchar(36) NOT NULL,
	"parameter" varchar(32) NOT NULL,
	"value" numeric(10, 3) NOT NULL,
	"unit" varchar(8) NOT NULL,
	"effective_from" timestamp (3) with time zone NOT NULL,
	"approved_by" varchar(100) NOT NULL,
	"created_by_id" varchar(36) NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cas_watchlist" (
	"id" varchar(36) PRIMARY KEY NOT NULL,
	"equipment_id" varchar(36) NOT NULL,
	"area_id" varchar(32) NOT NULL,
	"parameter" varchar(24) NOT NULL,
	"finding" text NOT NULL,
	"started_at" timestamp (3) with time zone NOT NULL,
	"pic" varchar(100) NOT NULL,
	"recommended_action" text,
	"current_condition" text,
	"status" varchar(8) NOT NULL,
	"closed_at" timestamp (3) with time zone,
	"close_reason" text,
	"closed_by_id" varchar(36),
	"closed_by_name" varchar(100),
	"source_ref" varchar(36),
	"open_key" char(64),
	"created_by_id" varchar(36) NOT NULL,
	"created_by_name" varchar(100) NOT NULL,
	"version" integer NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cas_watchlist_updates" (
	"id" varchar(36) PRIMARY KEY NOT NULL,
	"watchlist_id" varchar(36) NOT NULL,
	"note" text NOT NULL,
	"current_condition" text,
	"actor_id" varchar(36) NOT NULL,
	"actor_name" varchar(100) NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "cas_audit_time_idx" ON "cas_audit" USING btree ("created_at","id");--> statement-breakpoint
CREATE INDEX "cas_audit_area_idx" ON "cas_audit" USING btree ("area_id","created_at");--> statement-breakpoint
CREATE INDEX "cas_breakdown_updates_event_idx" ON "cas_breakdown_updates" USING btree ("breakdown_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "cas_breakdowns_active_uq" ON "cas_breakdowns" USING btree ("active_key");--> statement-breakpoint
CREATE INDEX "cas_breakdowns_import_idx" ON "cas_breakdowns" USING btree ("import_batch_id");--> statement-breakpoint
CREATE INDEX "cas_breakdowns_equipment_idx" ON "cas_breakdowns" USING btree ("equipment_id","started_at");--> statement-breakpoint
CREATE INDEX "cas_breakdowns_area_idx" ON "cas_breakdowns" USING btree ("area_id","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "cas_equipment_sec_uq" ON "cas_equipment" USING btree ("sec");--> statement-breakpoint
CREATE INDEX "cas_equipment_area_idx" ON "cas_equipment" USING btree ("area_id","sort_order");--> statement-breakpoint
CREATE UNIQUE INDEX "cas_idempotency_actor_key_uq" ON "cas_idempotency" USING btree ("actor_id","request_key");--> statement-breakpoint
CREATE UNIQUE INDEX "cas_import_batches_hash_uq" ON "cas_import_batches" USING btree ("active_hash");--> statement-breakpoint
CREATE INDEX "cas_import_batches_time_idx" ON "cas_import_batches" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "cas_import_rows_batch_row_uq" ON "cas_import_rows" USING btree ("batch_id","row_no");--> statement-breakpoint
CREATE INDEX "cas_meter_events_equipment_idx" ON "cas_meter_events" USING btree ("equipment_id","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "cas_readings_session_equipment_uq" ON "cas_readings" USING btree ("session_id","revision","equipment_id");--> statement-breakpoint
CREATE INDEX "cas_readings_equipment_time_idx" ON "cas_readings" USING btree ("equipment_id","measured_at");--> statement-breakpoint
CREATE UNIQUE INDEX "cas_relationships_active_uq" ON "cas_relationships" USING btree ("active_key");--> statement-breakpoint
CREATE INDEX "cas_relationships_compressor_idx" ON "cas_relationships" USING btree ("compressor_id");--> statement-breakpoint
CREATE INDEX "cas_relationships_dryer_idx" ON "cas_relationships" USING btree ("dryer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "cas_revisions_session_uq" ON "cas_session_revisions" USING btree ("session_id","revision");--> statement-breakpoint
CREATE UNIQUE INDEX "cas_sessions_area_date_uq" ON "cas_sessions" USING btree ("area_id","business_date");--> statement-breakpoint
CREATE INDEX "cas_sessions_date_idx" ON "cas_sessions" USING btree ("business_date");--> statement-breakpoint
CREATE INDEX "cas_sessions_import_idx" ON "cas_sessions" USING btree ("import_batch_id");--> statement-breakpoint
CREATE INDEX "cas_thresholds_scope_idx" ON "cas_thresholds" USING btree ("scope_type","scope_id","parameter","effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "cas_watchlist_open_uq" ON "cas_watchlist" USING btree ("open_key");--> statement-breakpoint
CREATE INDEX "cas_watchlist_area_idx" ON "cas_watchlist" USING btree ("area_id","status","started_at");--> statement-breakpoint
CREATE INDEX "cas_watchlist_equipment_idx" ON "cas_watchlist" USING btree ("equipment_id","started_at");--> statement-breakpoint
CREATE INDEX "cas_watchlist_updates_item_idx" ON "cas_watchlist_updates" USING btree ("watchlist_id","created_at");