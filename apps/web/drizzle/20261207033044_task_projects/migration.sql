CREATE TABLE `task_projects` (
	`id` text PRIMARY KEY,
	`account_id` text NOT NULL,
	`name` text NOT NULL,
	`repository_url` text NOT NULL,
	`base_branch` text NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_task_projects_account_id_accounts_id_fk` FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE `tasks` ADD `project_id` text REFERENCES task_projects(id);--> statement-breakpoint
CREATE INDEX `task_projects_account` ON `task_projects` (`account_id`,`created_at`,`id`);