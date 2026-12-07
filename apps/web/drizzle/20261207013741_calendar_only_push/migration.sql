CREATE TABLE `__new_push_subscriptions` (
	`id` text PRIMARY KEY,
	`account_id` text NOT NULL,
	`mailbox_id` text,
	`session_id` text NOT NULL,
	`security_revision` text NOT NULL,
	`endpoint` text NOT NULL,
	`p256dh` text NOT NULL,
	`auth` text NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_push_subscriptions_account_id_accounts_id_fk` FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`),
	CONSTRAINT `fk_push_subscriptions_mailbox_id_mailboxes_id_fk` FOREIGN KEY (`mailbox_id`) REFERENCES `mailboxes`(`id`)
);
--> statement-breakpoint
INSERT INTO `__new_push_subscriptions`(`id`, `account_id`, `mailbox_id`, `session_id`, `security_revision`, `endpoint`, `p256dh`, `auth`, `created_at`) SELECT `id`, `account_id`, `mailbox_id`, `session_id`, `security_revision`, `endpoint`, `p256dh`, `auth`, `created_at` FROM `push_subscriptions`;--> statement-breakpoint
-- Preserve both outboxes before replacing their parent table under foreign-key enforcement.
CREATE TABLE `__mail_push_outbox_backup` AS
SELECT `mailbox_id`, `message_id`, `subscription_id`, `created_at`,
    `next_attempt_at`, `attempts`, `lease`, `completed_at`
FROM `mail_push_outbox`;
--> statement-breakpoint
DROP TABLE `mail_push_outbox`;
--> statement-breakpoint
CREATE TABLE `__calendar_push_outbox_backup` AS
SELECT `event_id`, `subscription_id`, `remind_at`, `expires_at`,
    `next_attempt_at`, `attempts`, `lease`, `completed_at`
FROM `calendar_push_outbox`;
--> statement-breakpoint
DROP TABLE `calendar_push_outbox`;
--> statement-breakpoint
DROP TABLE `push_subscriptions`;--> statement-breakpoint
ALTER TABLE `__new_push_subscriptions` RENAME TO `push_subscriptions`;--> statement-breakpoint
CREATE UNIQUE INDEX `push_subscription_endpoint` ON `push_subscriptions` (`endpoint`);--> statement-breakpoint
CREATE INDEX `push_subscription_session` ON `push_subscriptions` (`session_id`);
--> statement-breakpoint
CREATE TABLE `mail_push_outbox` (
	`mailbox_id` text NOT NULL,
	`message_id` text NOT NULL,
	`subscription_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`next_attempt_at` integer NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`lease` text,
	`completed_at` integer,
	CONSTRAINT `mail_push_outbox_pk` PRIMARY KEY(`mailbox_id`, `message_id`, `subscription_id`),
	CONSTRAINT `fk_mail_push_outbox_mailbox_id_mailboxes_id_fk` FOREIGN KEY (`mailbox_id`) REFERENCES `mailboxes`(`id`),
	CONSTRAINT `fk_mail_push_outbox_subscription_id_push_subscriptions_id_fk` FOREIGN KEY (`subscription_id`) REFERENCES `push_subscriptions`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO `mail_push_outbox` (`mailbox_id`, `message_id`, `subscription_id`, `created_at`,
    `next_attempt_at`, `attempts`, `lease`, `completed_at`)
SELECT `mailbox_id`, `message_id`, `subscription_id`, `created_at`,
    `next_attempt_at`, `attempts`, `lease`, `completed_at`
FROM `__mail_push_outbox_backup`;
--> statement-breakpoint
DROP TABLE `__mail_push_outbox_backup`;
--> statement-breakpoint
CREATE TABLE `calendar_push_outbox` (
    `event_id` text NOT NULL,
    `subscription_id` text NOT NULL,
    `remind_at` integer NOT NULL,
    `expires_at` integer NOT NULL,
    `next_attempt_at` integer NOT NULL,
    `attempts` integer DEFAULT 0 NOT NULL,
    `lease` text,
    `completed_at` integer,
    CONSTRAINT `calendar_push_outbox_pk` PRIMARY KEY(`event_id`, `subscription_id`, `remind_at`),
    CONSTRAINT `fk_calendar_push_outbox_event_id_calendar_events_id_fk` FOREIGN KEY (`event_id`) REFERENCES `calendar_events`(`id`) ON DELETE CASCADE,
    CONSTRAINT `fk_calendar_push_outbox_subscription_id_push_subscriptions_id_fk` FOREIGN KEY (`subscription_id`) REFERENCES `push_subscriptions`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO `calendar_push_outbox` (`event_id`, `subscription_id`, `remind_at`, `expires_at`,
    `next_attempt_at`, `attempts`, `lease`, `completed_at`)
SELECT `event_id`, `subscription_id`, `remind_at`, `expires_at`,
    `next_attempt_at`, `attempts`, `lease`, `completed_at`
FROM `__calendar_push_outbox_backup`;
--> statement-breakpoint
DROP TABLE `__calendar_push_outbox_backup`;
--> statement-breakpoint
CREATE INDEX `mail_push_pending` ON `mail_push_outbox` (`completed_at`,`next_attempt_at`);
--> statement-breakpoint
CREATE INDEX `calendar_push_pending` ON `calendar_push_outbox` (`completed_at`,`next_attempt_at`);
--> statement-breakpoint
CREATE INDEX `calendar_push_expiry` ON `calendar_push_outbox` (`expires_at`);
