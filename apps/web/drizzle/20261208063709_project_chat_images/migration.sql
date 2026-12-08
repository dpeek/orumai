CREATE TABLE `project_chat_images` (
	`project_id` text NOT NULL,
	`request_id` text NOT NULL,
	`id` text NOT NULL,
	`name` text NOT NULL,
	`media_type` text NOT NULL,
	`size` integer NOT NULL,
	`object_key` text NOT NULL,
	`position` integer,
	CONSTRAINT `project_chat_images_pk` PRIMARY KEY(`project_id`, `request_id`, `id`),
	CONSTRAINT `fk_project_chat_images_project_id_task_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `task_projects`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_project_chat_images_object_key_file_objects_key_fk` FOREIGN KEY (`object_key`) REFERENCES `file_objects`(`key`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `project_chat_images_object` ON `project_chat_images` (`object_key`);