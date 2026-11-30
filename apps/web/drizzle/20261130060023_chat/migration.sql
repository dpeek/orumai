CREATE TABLE `chat_channels` (
	`id` text PRIMARY KEY,
	`team_id` text NOT NULL,
	`name` text NOT NULL,
	CONSTRAINT `fk_chat_channels_team_id_teams_id_fk` FOREIGN KEY (`team_id`) REFERENCES `teams`(`id`) ON DELETE CASCADE,
	CONSTRAINT `chat_channels_team_id_name_unique` UNIQUE(`team_id`,`name`)
);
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
	CONSTRAINT `chat_messages_channel_id_author_id_request_id_unique` UNIQUE(`channel_id`,`author_id`,`request_id`)
);
--> statement-breakpoint
CREATE VIEW `chat_channel_members` AS
  SELECT c.id AS channel_id, t.owner_id AS account_id
  FROM "chat_channels" c JOIN "teams" t ON t.id = c.team_id
  WHERE c.name = 'general'
  UNION ALL
  SELECT c.id, m.account_id
  FROM "chat_channels" c JOIN "team_memberships" m ON m.team_id = c.team_id
  WHERE c.name = 'general' AND m.accepted_at IS NOT NULL;
--> statement-breakpoint
INSERT INTO chat_channels (id, team_id, name)
SELECT lower(hex(randomblob(16))), id, 'general' FROM teams;
