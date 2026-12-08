CREATE TABLE `cas_import_batches` (
	`id` varchar(36) NOT NULL,
	`filename` varchar(200) NOT NULL,
	`sha256` char(64) NOT NULL,
	`active_hash` char(64),
	`content` mediumtext NOT NULL,
	`status` varchar(12) NOT NULL,
	`summary` mediumtext NOT NULL,
	`reason` text,
	`created_by_id` varchar(36) NOT NULL,
	`created_by_name` varchar(100) NOT NULL,
	`created_at` timestamp(3) NOT NULL,
	`committed_at` timestamp(3),
	`closed_at` timestamp(3),
	`version` int NOT NULL,
	`updated_at` timestamp(3) NOT NULL,
	CONSTRAINT `cas_import_batches_id` PRIMARY KEY(`id`),
	CONSTRAINT `cas_import_batches_hash_uq` UNIQUE(`active_hash`)
);
--> statement-breakpoint
CREATE TABLE `cas_import_rows` (
	`id` varchar(36) NOT NULL,
	`batch_id` varchar(36) NOT NULL,
	`row_no` int NOT NULL,
	`raw` text NOT NULL,
	`disposition` varchar(12) NOT NULL,
	`issues` text NOT NULL,
	`equipment_id` varchar(36),
	`business_date` date,
	`session_id` varchar(36),
	CONSTRAINT `cas_import_rows_id` PRIMARY KEY(`id`),
	CONSTRAINT `cas_import_rows_batch_row_uq` UNIQUE(`batch_id`,`row_no`)
);
--> statement-breakpoint
ALTER TABLE `cas_breakdowns` ADD `import_batch_id` varchar(36);--> statement-breakpoint
ALTER TABLE `cas_breakdowns` ADD `end_estimated` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `cas_sessions` ADD `import_batch_id` varchar(36);--> statement-breakpoint
CREATE INDEX `cas_import_batches_time_idx` ON `cas_import_batches` (`created_at`);--> statement-breakpoint
CREATE INDEX `cas_breakdowns_import_idx` ON `cas_breakdowns` (`import_batch_id`);--> statement-breakpoint
CREATE INDEX `cas_sessions_import_idx` ON `cas_sessions` (`import_batch_id`);