CREATE TABLE `task_attachment_drafts` (
	`account_id` text NOT NULL,
	`task_id` text NOT NULL,
	`id` text NOT NULL,
	`name` text NOT NULL,
	`media_type` text NOT NULL,
	`size` integer NOT NULL,
	`created_at` integer NOT NULL,
	`state` text NOT NULL,
	`object_id` text NOT NULL,
	`sha256` text NOT NULL,
	`author` text NOT NULL,
	CONSTRAINT `task_attachment_drafts_pk` PRIMARY KEY(`account_id`, `task_id`, `id`)
);
--> statement-breakpoint
ALTER TABLE `task_attachments` ADD `object_id` text;
--> statement-breakpoint
ALTER TABLE `task_attachments` ADD `sha256` text;
--> statement-breakpoint
CREATE INDEX `task_attachment_drafts_cleanup` ON `task_attachment_drafts` (`created_at`);
--> statement-breakpoint
DROP TRIGGER `task_screenshot_cleanup`;
--> statement-breakpoint
CREATE TRIGGER `task_screenshot_cleanup`
BEFORE DELETE ON `tasks`
FOR EACH ROW BEGIN
  -- Allow pending R2 writes to settle before collecting their objects.
  INSERT INTO `deleted_task_attachments` (`account_id`, `task_id`, `id`, `delete_after`)
  SELECT account_id, task_id, COALESCE(object_id, id),
    CASE WHEN state = 'pending' THEN created_at + 3600000 ELSE 0 END
  FROM task_attachments WHERE account_id = OLD.account_id AND task_id = OLD.item_id;
END;
