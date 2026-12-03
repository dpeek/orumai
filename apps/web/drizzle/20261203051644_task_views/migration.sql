CREATE TABLE `task_views` (
	`account_id` text NOT NULL,
	`id` text NOT NULL,
	`name` text NOT NULL,
	`created_at` integer NOT NULL,
	`filters` text NOT NULL,
	`sort` text NOT NULL,
	`deleted_receipt` text,
	CONSTRAINT `task_views_pk` PRIMARY KEY(`account_id`, `id`)
);
