CREATE TABLE `mail_reader_status` (
	`mailbox_id` text NOT NULL,
	`message_id` text NOT NULL,
	`account_id` text NOT NULL,
	`unread` integer NOT NULL,
	`revision` integer NOT NULL,
	CONSTRAINT `mail_reader_status_pk` PRIMARY KEY(`mailbox_id`, `message_id`, `account_id`),
	CONSTRAINT `fk_mail_reader_status_account_id_accounts_id_fk` FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_mail_reader_status_mailbox_id_message_id_mail_index_messages_mailbox_id_id_fk` FOREIGN KEY (`mailbox_id`,`message_id`) REFERENCES `mail_index_messages`(`mailbox_id`,`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `mail_reader_status_account` ON `mail_reader_status` (`account_id`,`mailbox_id`);