ALTER TABLE `calendar_events` ADD `series_reminder` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `calendar_events` ADD `series_remind_at` integer;--> statement-breakpoint
CREATE TABLE `__new_calendar_push_outbox` (
	`event_id` text NOT NULL,
	`subscription_id` text NOT NULL,
	`remind_at` integer NOT NULL,
	`occurrence` text DEFAULT '' NOT NULL,
	`expires_at` integer NOT NULL,
	`next_attempt_at` integer NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`lease` text,
	`completed_at` integer,
	CONSTRAINT `calendar_push_outbox_pk` PRIMARY KEY(`event_id`, `subscription_id`, `remind_at`, `occurrence`),
	CONSTRAINT `fk_calendar_push_outbox_event_id_calendar_events_id_fk` FOREIGN KEY (`event_id`) REFERENCES `calendar_events`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_calendar_push_outbox_subscription_id_push_subscriptions_id_fk` FOREIGN KEY (`subscription_id`) REFERENCES `push_subscriptions`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO `__new_calendar_push_outbox`(`event_id`, `subscription_id`, `remind_at`, `expires_at`, `next_attempt_at`, `attempts`, `lease`, `completed_at`) SELECT `event_id`, `subscription_id`, `remind_at`, `expires_at`, `next_attempt_at`, `attempts`, `lease`, `completed_at` FROM `calendar_push_outbox`;--> statement-breakpoint
DROP TABLE `calendar_push_outbox`;--> statement-breakpoint
ALTER TABLE `__new_calendar_push_outbox` RENAME TO `calendar_push_outbox`;--> statement-breakpoint
CREATE INDEX `calendar_push_pending` ON `calendar_push_outbox` (`completed_at`,`next_attempt_at`);--> statement-breakpoint
CREATE INDEX `calendar_push_expiry` ON `calendar_push_outbox` (`expires_at`);--> statement-breakpoint
CREATE INDEX `calendar_series_reminder` ON `calendar_events` (`series_remind_at`);
