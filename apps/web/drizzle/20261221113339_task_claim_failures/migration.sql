CREATE TABLE `task_claim_failures` (
	`account_id` text NOT NULL,
	`task_id` text NOT NULL,
	`revision` text NOT NULL,
	`reference` text NOT NULL,
	`kind` text NOT NULL,
	`attempts` integer NOT NULL,
	`at` integer NOT NULL,
	`retry_at` integer NOT NULL,
	CONSTRAINT `task_claim_failures_pk` PRIMARY KEY(`account_id`, `task_id`),
	CONSTRAINT `fk_task_claim_failures_account_id_task_id_tasks_account_id_item_id_fk` FOREIGN KEY (`account_id`,`task_id`) REFERENCES `tasks`(`account_id`,`item_id`) ON DELETE CASCADE
);
