CREATE TABLE `account_task_fields` (
	`account_id` text NOT NULL,
	`field` text NOT NULL,
	`hidden` integer NOT NULL,
	CONSTRAINT `account_task_fields_pk` PRIMARY KEY(`account_id`, `field`),
	CONSTRAINT `fk_account_task_fields_account_id_accounts_id_fk` FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON DELETE CASCADE
);
