ALTER TABLE `bag_audit` DROP FOREIGN KEY `bag_audit_batch_id_replacement_batches_id_fk`;--> statement-breakpoint
ALTER TABLE `bag_audit` MODIFY COLUMN `batch_id` varchar(36) NULL;--> statement-breakpoint
ALTER TABLE `bag_audit` ADD CONSTRAINT `bag_audit_batch_id_replacement_batches_id_fk` FOREIGN KEY (`batch_id`) REFERENCES `replacement_batches`(`id`) ON DELETE SET NULL ON UPDATE NO ACTION;
