ALTER TABLE `file_changes` ADD `projected_version` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
UPDATE file_changes SET projected_version = version;
