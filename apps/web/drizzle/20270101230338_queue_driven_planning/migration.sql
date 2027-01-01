DROP INDEX IF EXISTS `automatic_planning_turns_day`;--> statement-breakpoint
CREATE INDEX `automatic_planning_turns_started` ON `automatic_planning_turns` (`project_id`,`started_at`);