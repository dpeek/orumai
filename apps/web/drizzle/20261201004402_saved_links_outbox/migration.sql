CREATE TABLE `link_changes` (
	`sequence` integer PRIMARY KEY AUTOINCREMENT,
	`owner_id` text NOT NULL,
	`link_id` text NOT NULL,
	`url` text,
	`saved_at` integer
);
--> statement-breakpoint
CREATE INDEX `link_changes_owner_sequence` ON `link_changes` (`owner_id`,`sequence`);