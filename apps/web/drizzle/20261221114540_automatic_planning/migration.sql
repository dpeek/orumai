CREATE TABLE `automatic_planning_settings` (
	`project_id` text PRIMARY KEY,
	`enabled` integer NOT NULL,
	`revision` text NOT NULL,
	CONSTRAINT `fk_automatic_planning_settings_project_id_task_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `task_projects`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `automatic_planning_turns` (
	`request_id` text PRIMARY KEY,
	`project_id` text NOT NULL,
	`day` integer NOT NULL,
	`started_at` integer NOT NULL,
	`lease_id` text NOT NULL,
	`token_id` text NOT NULL,
	`settings_revision` text NOT NULL,
	`repository_url` text NOT NULL,
	`base_branch` text NOT NULL,
	`commit_sha` text NOT NULL,
	`evidence` text NOT NULL,
	`outcome` text,
	`subject_id` text,
	`subject_evidence` text,
	CONSTRAINT `fk_automatic_planning_turns_project_id_task_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `task_projects`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `automatic_planning_turns_day` ON `automatic_planning_turns` (`project_id`,`day`);