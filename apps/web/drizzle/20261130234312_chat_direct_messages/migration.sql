CREATE TABLE `chat_conversations` (
	`id` text PRIMARY KEY,
	`channel_id` text UNIQUE,
	`participant_one_id` text,
	`participant_two_id` text,
	CONSTRAINT `fk_chat_conversations_channel_id_chat_channels_id_fk` FOREIGN KEY (`channel_id`) REFERENCES `chat_channels`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_chat_conversations_participant_one_id_accounts_id_fk` FOREIGN KEY (`participant_one_id`) REFERENCES `accounts`(`id`),
	CONSTRAINT `fk_chat_conversations_participant_two_id_accounts_id_fk` FOREIGN KEY (`participant_two_id`) REFERENCES `accounts`(`id`),
	CONSTRAINT `chat_conversations_participant_one_id_participant_two_id_unique` UNIQUE(`participant_one_id`,`participant_two_id`),
	CONSTRAINT "chat_conversation_type" CHECK(("channel_id" IS NOT NULL AND "channel_id" = "id"
         AND "participant_one_id" IS NULL AND "participant_two_id" IS NULL)
        OR ("channel_id" IS NULL
         AND "participant_one_id" IS NOT NULL AND "participant_two_id" IS NOT NULL
         AND "participant_one_id" < "participant_two_id"))
);
--> statement-breakpoint
INSERT INTO `chat_conversations` (`id`, `channel_id`)
SELECT `id`, `id` FROM `chat_channels`;
--> statement-breakpoint
CREATE TABLE `__new_chat_messages` (
	`conversation_id` text NOT NULL,
	`sequence` integer NOT NULL,
	`author_id` text NOT NULL,
	`request_id` text NOT NULL,
	`body` text NOT NULL,
	`sent_at` integer NOT NULL,
	CONSTRAINT `chat_messages_pk` PRIMARY KEY(`conversation_id`, `sequence`),
	CONSTRAINT `fk_chat_messages_conversation_id_chat_conversations_id_fk` FOREIGN KEY (`conversation_id`) REFERENCES `chat_conversations`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_chat_messages_author_id_accounts_id_fk` FOREIGN KEY (`author_id`) REFERENCES `accounts`(`id`),
	CONSTRAINT `chat_messages_channel_id_author_id_request_id_unique` UNIQUE(`conversation_id`,`author_id`,`request_id`)
);
--> statement-breakpoint
INSERT INTO `__new_chat_messages`(`conversation_id`, `sequence`, `author_id`, `request_id`, `body`, `sent_at`)
SELECT `channel_id`, `sequence`, `author_id`, `request_id`, `body`, `sent_at` FROM `chat_messages`;
--> statement-breakpoint
DROP TABLE `chat_messages`;--> statement-breakpoint
ALTER TABLE `__new_chat_messages` RENAME TO `chat_messages`;--> statement-breakpoint
CREATE INDEX `chat_conversations_participant_two` ON `chat_conversations` (`participant_two_id`);--> statement-breakpoint
CREATE VIEW `chat_conversation_members` AS
  SELECT channel_id AS conversation_id, account_id FROM "chat_channel_members"
  UNION ALL
  SELECT id, participant_one_id FROM "chat_conversations" WHERE participant_one_id IS NOT NULL
  UNION ALL
  SELECT id, participant_two_id FROM "chat_conversations" WHERE participant_two_id IS NOT NULL
;
