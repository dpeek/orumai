CREATE TABLE `task_approvals` (
	`task_id` text PRIMARY KEY,
	`decision_id` text NOT NULL UNIQUE,
	`project_id` text NOT NULL,
	`task_revision` text NOT NULL,
	`decision_revision` text NOT NULL,
	`repository_url` text NOT NULL,
	`base_branch` text NOT NULL,
	`release_mode` text NOT NULL,
	`prerequisite_ids` text NOT NULL,
	`approved_at` integer NOT NULL,
	`actor_id` text NOT NULL,
	CONSTRAINT `fk_task_approvals_actor_id_accounts_id_fk` FOREIGN KEY (`actor_id`) REFERENCES `accounts`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE `decisions` ADD `implementation` text;--> statement-breakpoint
ALTER TABLE `planning_jobs` ADD `implementation` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `planning_jobs` ADD `proposal_context` text;