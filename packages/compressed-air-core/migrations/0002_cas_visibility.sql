CREATE TABLE `cas_meter_events` (
	`id` varchar(36) NOT NULL,
	`equipment_id` varchar(36) NOT NULL,
	`type` varchar(12) NOT NULL,
	`occurred_at` timestamp(3) NOT NULL,
	`meter_before` decimal(12,3),
	`meter_after` decimal(12,3) NOT NULL,
	`notes` text NOT NULL,
	`created_by_id` varchar(36) NOT NULL,
	`created_by_name` varchar(100) NOT NULL,
	`created_at` timestamp(3) NOT NULL,
	CONSTRAINT `cas_meter_events_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `cas_relationships` (
	`id` varchar(36) NOT NULL,
	`compressor_id` varchar(36) NOT NULL,
	`dryer_id` varchar(36) NOT NULL,
	`effective_from` date NOT NULL,
	`ended_on` date,
	`active_key` varchar(73),
	`created_by_id` varchar(36) NOT NULL,
	`created_by_name` varchar(100) NOT NULL,
	`created_at` timestamp(3) NOT NULL,
	CONSTRAINT `cas_relationships_id` PRIMARY KEY(`id`),
	CONSTRAINT `cas_relationships_active_uq` UNIQUE(`active_key`)
);
--> statement-breakpoint
CREATE TABLE `cas_watchlist` (
	`id` varchar(36) NOT NULL,
	`equipment_id` varchar(36) NOT NULL,
	`area_id` varchar(32) NOT NULL,
	`parameter` varchar(24) NOT NULL,
	`finding` text NOT NULL,
	`started_at` timestamp(3) NOT NULL,
	`pic` varchar(100) NOT NULL,
	`recommended_action` text,
	`current_condition` text,
	`status` varchar(8) NOT NULL,
	`closed_at` timestamp(3),
	`close_reason` text,
	`closed_by_id` varchar(36),
	`closed_by_name` varchar(100),
	`source_ref` varchar(36),
	`open_key` char(64),
	`created_by_id` varchar(36) NOT NULL,
	`created_by_name` varchar(100) NOT NULL,
	`version` int NOT NULL,
	`created_at` timestamp(3) NOT NULL,
	`updated_at` timestamp(3) NOT NULL,
	CONSTRAINT `cas_watchlist_id` PRIMARY KEY(`id`),
	CONSTRAINT `cas_watchlist_open_uq` UNIQUE(`open_key`)
);
--> statement-breakpoint
CREATE TABLE `cas_watchlist_updates` (
	`id` varchar(36) NOT NULL,
	`watchlist_id` varchar(36) NOT NULL,
	`note` text NOT NULL,
	`current_condition` text,
	`actor_id` varchar(36) NOT NULL,
	`actor_name` varchar(100) NOT NULL,
	`created_at` timestamp(3) NOT NULL,
	CONSTRAINT `cas_watchlist_updates_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE INDEX `cas_meter_events_equipment_idx` ON `cas_meter_events` (`equipment_id`,`occurred_at`);--> statement-breakpoint
CREATE INDEX `cas_relationships_compressor_idx` ON `cas_relationships` (`compressor_id`);--> statement-breakpoint
CREATE INDEX `cas_relationships_dryer_idx` ON `cas_relationships` (`dryer_id`);--> statement-breakpoint
CREATE INDEX `cas_watchlist_area_idx` ON `cas_watchlist` (`area_id`,`status`,`started_at`);--> statement-breakpoint
CREATE INDEX `cas_watchlist_equipment_idx` ON `cas_watchlist` (`equipment_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `cas_watchlist_updates_item_idx` ON `cas_watchlist_updates` (`watchlist_id`,`created_at`);