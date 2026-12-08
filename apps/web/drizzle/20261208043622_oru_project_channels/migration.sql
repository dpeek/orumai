CREATE TABLE `project_chat_sessions` (
	`project_id` text PRIMARY KEY,
	`session_id` text NOT NULL,
	`repository_url` text NOT NULL,
	`branch` text NOT NULL,
	CONSTRAINT `fk_project_chat_sessions_project_id_task_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `task_projects`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `project_chat_turns` (
	`project_id` text NOT NULL,
	`sequence` integer NOT NULL,
	`request_id` text NOT NULL,
	`session_id` text NOT NULL,
	`body` text NOT NULL,
	`status` text NOT NULL,
	`activity` text,
	`sent_at` integer NOT NULL,
	`reply` text DEFAULT '' NOT NULL,
	`replied_at` integer,
	`branch` text,
	`commit_sha` text,
	`lease_id` text,
	`lease_token_id` text,
	`lease_until` integer,
	CONSTRAINT `project_chat_turns_pk` PRIMARY KEY(`project_id`, `sequence`),
	CONSTRAINT `fk_project_chat_turns_project_id_task_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `task_projects`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `project_chat_request` ON `project_chat_turns` (`project_id`,`request_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `project_chat_pending` ON `project_chat_turns` (`project_id`) WHERE "project_chat_turns"."status" IN ('queued', 'active', 'stopping', 'interrupted');