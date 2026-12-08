ALTER TABLE `calendars` ADD `feed_url` text;--> statement-breakpoint
ALTER TABLE `calendars` ADD `feed_updated_at` integer;--> statement-breakpoint
ALTER TABLE `calendars` ADD `feed_next_at` integer;--> statement-breakpoint
ALTER TABLE `calendars` ADD `feed_interval` integer;--> statement-breakpoint
ALTER TABLE `calendars` ADD `feed_failures` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `calendars` ADD `feed_lease` text;--> statement-breakpoint
CREATE INDEX `calendar_feed_due` ON `calendars` (`feed_next_at`);