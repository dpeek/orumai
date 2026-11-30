DROP VIEW `chat_channel_members`;
--> statement-breakpoint
-- Stage the data before rebuilding the parent and child tables. This also
-- keeps the foreign keys independent of SQLite's rename settings.
CREATE TABLE `__chat_channels_backup` AS
SELECT c.id, t.owner_id, CASE WHEN c.name = 'general' THEN t.name ELSE t.name || ' · ' || c.name END AS name
FROM chat_channels c JOIN teams t ON t.id = c.team_id;
--> statement-breakpoint
CREATE TABLE `__chat_memberships_backup` AS
SELECT c.id AS channel_id, m.account_id FROM chat_channels c
JOIN teams t ON t.id = c.team_id
JOIN team_memberships m ON m.team_id = c.team_id
WHERE c.name = 'general' AND m.accepted_at IS NOT NULL AND m.account_id <> t.owner_id;
--> statement-breakpoint
CREATE TABLE `__chat_messages_backup` AS
SELECT channel_id, sequence, author_id, request_id, body, sent_at FROM chat_messages;
--> statement-breakpoint
DROP TABLE `chat_messages`;
--> statement-breakpoint
DROP TABLE `chat_channels`;
--> statement-breakpoint
CREATE TABLE `chat_channels` (
	`id` text PRIMARY KEY,
	`owner_id` text NOT NULL,
	`name` text NOT NULL,
	CONSTRAINT `fk_chat_channels_owner_id_accounts_id_fk` FOREIGN KEY (`owner_id`) REFERENCES `accounts`(`id`)
);
--> statement-breakpoint
INSERT INTO chat_channels (id, owner_id, name)
SELECT id, owner_id, name FROM `__chat_channels_backup`;
--> statement-breakpoint
CREATE TABLE `chat_channel_memberships` (
	`channel_id` text NOT NULL,
	`account_id` text NOT NULL,
	CONSTRAINT `chat_channel_memberships_pk` PRIMARY KEY(`channel_id`, `account_id`),
	CONSTRAINT `fk_chat_channel_memberships_channel_id_chat_channels_id_fk` FOREIGN KEY (`channel_id`) REFERENCES `chat_channels`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_chat_channel_memberships_account_id_accounts_id_fk` FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`)
);
--> statement-breakpoint
INSERT INTO chat_channel_memberships (channel_id, account_id)
SELECT channel_id, account_id FROM `__chat_memberships_backup`;
--> statement-breakpoint
CREATE INDEX `chat_channel_memberships_account_id` ON `chat_channel_memberships` (`account_id`);
--> statement-breakpoint
CREATE TABLE `chat_messages` (
	`channel_id` text NOT NULL,
	`sequence` integer NOT NULL,
	`author_id` text NOT NULL,
	`request_id` text NOT NULL,
	`body` text NOT NULL,
	`sent_at` integer NOT NULL,
	CONSTRAINT `chat_messages_pk` PRIMARY KEY(`channel_id`, `sequence`),
	CONSTRAINT `fk_chat_messages_channel_id_chat_channels_id_fk` FOREIGN KEY (`channel_id`) REFERENCES `chat_channels`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_chat_messages_author_id_accounts_id_fk` FOREIGN KEY (`author_id`) REFERENCES `accounts`(`id`),
	CONSTRAINT `chat_messages_channel_id_author_id_request_id_unique` UNIQUE(`channel_id`, `author_id`, `request_id`)
);
--> statement-breakpoint
INSERT INTO chat_messages (channel_id, sequence, author_id, request_id, body, sent_at)
SELECT channel_id, sequence, author_id, request_id, body, sent_at FROM `__chat_messages_backup`;
--> statement-breakpoint
DROP TABLE `__chat_messages_backup`;
--> statement-breakpoint
DROP TABLE `__chat_memberships_backup`;
--> statement-breakpoint
DROP TABLE `__chat_channels_backup`;
--> statement-breakpoint
CREATE VIEW `chat_channel_members` AS
  SELECT id AS channel_id, owner_id AS account_id FROM "chat_channels"
  UNION ALL
  SELECT channel_id, account_id FROM "chat_channel_memberships";
