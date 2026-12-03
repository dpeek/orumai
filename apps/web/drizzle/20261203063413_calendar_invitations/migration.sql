CREATE TABLE `calendar_invitations` (
	`account_id` text NOT NULL,
	`organizer` text NOT NULL,
	`uid` text NOT NULL,
	`event_id` text NOT NULL,
	CONSTRAINT `calendar_invitations_pk` PRIMARY KEY(`account_id`, `organizer`, `uid`),
	CONSTRAINT `fk_calendar_invitations_account_id_accounts_id_fk` FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON DELETE CASCADE
);
