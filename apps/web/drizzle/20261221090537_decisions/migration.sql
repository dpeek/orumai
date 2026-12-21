CREATE TABLE `decisions` (
	`id` text PRIMARY KEY,
	`goal_id` text NOT NULL,
	`proposal` text NOT NULL,
	`commit_sha` text,
	`status` text NOT NULL,
	`deferred_until` integer,
	`revision` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `fk_decisions_goal_id_planning_goals_id_fk` FOREIGN KEY (`goal_id`) REFERENCES `planning_goals`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `planning_goals` (
	`id` text PRIMARY KEY,
	`project_id` text NOT NULL,
	`fields` text NOT NULL,
	`revision` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `fk_planning_goals_project_id_task_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `task_projects`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `planning_history` (
	`request_id` text PRIMARY KEY,
	`project_id` text NOT NULL,
	`decision_id` text,
	`action` text NOT NULL,
	`payload` text NOT NULL,
	`at` integer NOT NULL,
	CONSTRAINT `fk_planning_history_project_id_task_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `task_projects`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `planning_jobs` (
	`request_id` text PRIMARY KEY,
	`project_id` text NOT NULL,
	`goal_id` text NOT NULL,
	`decision_id` text,
	`created_at` integer NOT NULL,
	`status` text NOT NULL,
	`lease_id` text,
	`lease_token_id` text,
	`lease_until` integer,
	`repository_url` text NOT NULL,
	`base_branch` text NOT NULL,
	`goal_revision` text NOT NULL,
	`decision_revision` text,
	`error` text,
	CONSTRAINT `fk_planning_jobs_project_id_task_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `task_projects`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_planning_jobs_goal_id_planning_goals_id_fk` FOREIGN KEY (`goal_id`) REFERENCES `planning_goals`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_planning_jobs_decision_id_decisions_id_fk` FOREIGN KEY (`decision_id`) REFERENCES `decisions`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `decisions_goal` ON `decisions` (`goal_id`);--> statement-breakpoint
CREATE INDEX `planning_goals_project` ON `planning_goals` (`project_id`);--> statement-breakpoint
CREATE INDEX `planning_history_project` ON `planning_history` (`project_id`,`at`);--> statement-breakpoint
CREATE INDEX `planning_history_decision` ON `planning_history` (`decision_id`);--> statement-breakpoint
CREATE INDEX `planning_jobs_queue` ON `planning_jobs` (`status`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `planning_jobs_active` ON `planning_jobs` (`project_id`) WHERE "planning_jobs"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX `planning_jobs_goal` ON `planning_jobs` (`goal_id`) WHERE "planning_jobs"."decision_id" IS NULL AND "planning_jobs"."status" IN ('queued', 'active');--> statement-breakpoint
CREATE UNIQUE INDEX `planning_jobs_reply` ON `planning_jobs` (`decision_id`) WHERE "planning_jobs"."status" IN ('queued', 'active');