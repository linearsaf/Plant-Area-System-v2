CREATE TABLE `cas_areas` (
	`id` varchar(32) NOT NULL,
	`label` varchar(80) NOT NULL,
	`sec_prefix` varchar(8) NOT NULL,
	`line` int,
	`sort_order` int NOT NULL,
	CONSTRAINT `cas_areas_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `cas_audit` (
	`id` varchar(36) NOT NULL,
	`actor_id` varchar(36) NOT NULL,
	`actor_name` varchar(100) NOT NULL,
	`action` varchar(64) NOT NULL,
	`target_type` varchar(16) NOT NULL,
	`target_id` varchar(36) NOT NULL,
	`area_id` varchar(32),
	`details` text NOT NULL,
	`created_at` timestamp(3) NOT NULL,
	CONSTRAINT `cas_audit_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `cas_breakdown_updates` (
	`id` varchar(36) NOT NULL,
	`breakdown_id` varchar(36) NOT NULL,
	`note` text NOT NULL,
	`pic` varchar(100),
	`actor_id` varchar(36) NOT NULL,
	`actor_name` varchar(100) NOT NULL,
	`created_at` timestamp(3) NOT NULL,
	CONSTRAINT `cas_breakdown_updates_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `cas_breakdowns` (
	`id` varchar(36) NOT NULL,
	`equipment_id` varchar(36) NOT NULL,
	`area_id` varchar(32) NOT NULL,
	`started_at` timestamp(3) NOT NULL,
	`ended_at` timestamp(3),
	`reason` text NOT NULL,
	`pic` varchar(100) NOT NULL,
	`action` text,
	`remarks` text,
	`resolution_action` text,
	`resolved_by` varchar(100),
	`opened_session_id` varchar(36) NOT NULL,
	`closed_session_id` varchar(36),
	`opened_by_id` varchar(36) NOT NULL,
	`opened_by_name` varchar(100) NOT NULL,
	`closed_by_id` varchar(36),
	`closed_by_name` varchar(100),
	`active_key` varchar(36),
	`version` int NOT NULL,
	`created_at` timestamp(3) NOT NULL,
	`updated_at` timestamp(3) NOT NULL,
	CONSTRAINT `cas_breakdowns_id` PRIMARY KEY(`id`),
	CONSTRAINT `cas_breakdowns_active_uq` UNIQUE(`active_key`)
);
--> statement-breakpoint
CREATE TABLE `cas_equipment` (
	`id` varchar(36) NOT NULL,
	`area_id` varchar(32) NOT NULL,
	`sec` varchar(24) NOT NULL,
	`display_sec` varchar(24) NOT NULL,
	`kind` varchar(12) NOT NULL,
	`name` varchar(120),
	`manufacturer` varchar(120),
	`model` varchar(120),
	`serial` varchar(120),
	`installed_on` date,
	`commissioned_on` date,
	`specs` text,
	`host_asset_id` varchar(64),
	`effective_from` date NOT NULL,
	`retired_on` date,
	`sort_order` int NOT NULL,
	`version` int NOT NULL,
	`created_at` timestamp(3) NOT NULL,
	`updated_at` timestamp(3) NOT NULL,
	CONSTRAINT `cas_equipment_id` PRIMARY KEY(`id`),
	CONSTRAINT `cas_equipment_sec_uq` UNIQUE(`sec`)
);
--> statement-breakpoint
CREATE TABLE `cas_idempotency` (
	`id` varchar(36) NOT NULL,
	`actor_id` varchar(36) NOT NULL,
	`request_key` varchar(128) NOT NULL,
	`payload_hash` char(64) NOT NULL,
	`action` varchar(64) NOT NULL,
	`target_id` varchar(36) NOT NULL,
	`status` int NOT NULL,
	`response` text NOT NULL,
	`created_at` timestamp(3) NOT NULL,
	CONSTRAINT `cas_idempotency_id` PRIMARY KEY(`id`),
	CONSTRAINT `cas_idempotency_actor_key_uq` UNIQUE(`actor_id`,`request_key`)
);
--> statement-breakpoint
CREATE TABLE `cas_readings` (
	`id` varchar(36) NOT NULL,
	`session_id` varchar(36) NOT NULL,
	`revision` int NOT NULL,
	`equipment_id` varchar(36) NOT NULL,
	`kind` varchar(12) NOT NULL,
	`status` varchar(12),
	`pressure_bar` decimal(10,3),
	`element_outlet_c` decimal(10,3),
	`output_c` decimal(10,3),
	`running_hours` decimal(12,3),
	`pdp_c` decimal(10,3),
	`inlet_c` decimal(10,3),
	`outlet_c` decimal(10,3),
	`condensate` varchar(8),
	`remarks` text,
	`breakdown_id` varchar(36),
	`measured_at` timestamp(3) NOT NULL,
	CONSTRAINT `cas_readings_id` PRIMARY KEY(`id`),
	CONSTRAINT `cas_readings_session_equipment_uq` UNIQUE(`session_id`,`revision`,`equipment_id`)
);
--> statement-breakpoint
CREATE TABLE `cas_session_revisions` (
	`id` varchar(36) NOT NULL,
	`session_id` varchar(36) NOT NULL,
	`revision` int NOT NULL,
	`measured_at` timestamp(3) NOT NULL,
	`submitted_at` timestamp(3) NOT NULL,
	`submitted_by_id` varchar(36) NOT NULL,
	`submitted_by_name` varchar(100) NOT NULL,
	`raw_mill` varchar(4),
	`cooling_tower` varchar(4),
	`flow` decimal(10,3),
	`reason` text,
	CONSTRAINT `cas_session_revisions_id` PRIMARY KEY(`id`),
	CONSTRAINT `cas_revisions_session_uq` UNIQUE(`session_id`,`revision`)
);
--> statement-breakpoint
CREATE TABLE `cas_sessions` (
	`id` varchar(36) NOT NULL,
	`area_id` varchar(32) NOT NULL,
	`business_date` date NOT NULL,
	`status` varchar(12) NOT NULL,
	`owner_id` varchar(36) NOT NULL,
	`owner_name` varchar(100) NOT NULL,
	`draft` text,
	`current_revision` int,
	`version` int NOT NULL,
	`created_at` timestamp(3) NOT NULL,
	`updated_at` timestamp(3) NOT NULL,
	`submitted_at` timestamp(3),
	CONSTRAINT `cas_sessions_id` PRIMARY KEY(`id`),
	CONSTRAINT `cas_sessions_area_date_uq` UNIQUE(`area_id`,`business_date`)
);
--> statement-breakpoint
CREATE TABLE `cas_thresholds` (
	`id` varchar(36) NOT NULL,
	`scope_type` varchar(12) NOT NULL,
	`scope_id` varchar(36) NOT NULL,
	`parameter` varchar(32) NOT NULL,
	`value` decimal(10,3) NOT NULL,
	`unit` varchar(8) NOT NULL,
	`effective_from` timestamp(3) NOT NULL,
	`approved_by` varchar(100) NOT NULL,
	`created_by_id` varchar(36) NOT NULL,
	`created_at` timestamp(3) NOT NULL,
	CONSTRAINT `cas_thresholds_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE INDEX `cas_audit_time_idx` ON `cas_audit` (`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `cas_audit_area_idx` ON `cas_audit` (`area_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `cas_breakdown_updates_event_idx` ON `cas_breakdown_updates` (`breakdown_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `cas_breakdowns_equipment_idx` ON `cas_breakdowns` (`equipment_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `cas_breakdowns_area_idx` ON `cas_breakdowns` (`area_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `cas_equipment_area_idx` ON `cas_equipment` (`area_id`,`sort_order`);--> statement-breakpoint
CREATE INDEX `cas_readings_equipment_time_idx` ON `cas_readings` (`equipment_id`,`measured_at`);--> statement-breakpoint
CREATE INDEX `cas_sessions_date_idx` ON `cas_sessions` (`business_date`);--> statement-breakpoint
CREATE INDEX `cas_thresholds_scope_idx` ON `cas_thresholds` (`scope_type`,`scope_id`,`parameter`,`effective_from`);