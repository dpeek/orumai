CREATE TABLE `workspace_deleted_task_attachments` (
	`workspace_id` text NOT NULL,
	`task_id` text NOT NULL,
	`id` text NOT NULL,
	`object_key` text NOT NULL UNIQUE,
	`delete_after` integer NOT NULL,
	CONSTRAINT `workspace_deleted_task_attachments_pk` PRIMARY KEY(`workspace_id`, `task_id`, `id`),
	CONSTRAINT `fk_workspace_deleted_task_attachments_workspace_id_teams_id_fk` FOREIGN KEY (`workspace_id`) REFERENCES `teams`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `workspace_task_attachment_drafts` (
	`workspace_id` text NOT NULL,
	`task_id` text NOT NULL,
	`id` text NOT NULL,
	`name` text NOT NULL,
	`media_type` text NOT NULL,
	`size` integer NOT NULL,
	`created_at` integer NOT NULL,
	`state` text NOT NULL,
	`object_id` text NOT NULL,
	`object_key` text NOT NULL UNIQUE,
	`sha256` text NOT NULL,
	`author` text NOT NULL,
	`author_account_id` text NOT NULL,
	CONSTRAINT `workspace_task_attachment_drafts_pk` PRIMARY KEY(`workspace_id`, `task_id`, `id`),
	CONSTRAINT `fk_workspace_task_attachment_drafts_workspace_id_teams_id_fk` FOREIGN KEY (`workspace_id`) REFERENCES `teams`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `workspace_task_attachments` (
	`workspace_id` text NOT NULL,
	`task_id` text NOT NULL,
	`id` text NOT NULL,
	`name` text NOT NULL,
	`media_type` text NOT NULL,
	`size` integer NOT NULL,
	`created_at` integer NOT NULL,
	`state` text NOT NULL,
	`inline_delete_after` integer,
	`object_id` text,
	`object_key` text NOT NULL UNIQUE,
	`sha256` text,
	CONSTRAINT `workspace_task_attachments_pk` PRIMARY KEY(`workspace_id`, `task_id`, `id`),
	CONSTRAINT `fk_workspace_task_attachments_workspace_id_task_id_workspace_tasks_workspace_id_item_id_fk` FOREIGN KEY (`workspace_id`,`task_id`) REFERENCES `workspace_tasks`(`workspace_id`,`item_id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `workspace_task_projects` (
	`workspace_id` text NOT NULL,
	`id` text NOT NULL,
	`name` text NOT NULL,
	`repository_url` text NOT NULL,
	`base_branch` text NOT NULL,
	`created_at` integer NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	CONSTRAINT `workspace_task_projects_pk` PRIMARY KEY(`workspace_id`, `id`),
	CONSTRAINT `fk_workspace_task_projects_workspace_id_teams_id_fk` FOREIGN KEY (`workspace_id`) REFERENCES `teams`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `workspace_task_runs` (
	`workspace_id` text NOT NULL,
	`task_id` text NOT NULL,
	`id` text NOT NULL,
	`claim_revision` text NOT NULL,
	`assignment_request_revision` text,
	`phase` text NOT NULL,
	`started_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`expires_at` integer,
	`finished_at` integer,
	`outcome` text,
	`summary` text,
	`reason` text,
	`deployment_url` text,
	`runner_account_id` text NOT NULL,
	CONSTRAINT `workspace_task_runs_pk` PRIMARY KEY(`workspace_id`, `task_id`),
	CONSTRAINT `fk_workspace_task_runs_workspace_id_task_id_workspace_tasks_workspace_id_item_id_fk` FOREIGN KEY (`workspace_id`,`task_id`) REFERENCES `workspace_tasks`(`workspace_id`,`item_id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `workspace_tasks` (
	`workspace_id` text NOT NULL,
	`item_id` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'not-started' NOT NULL,
	`priority` text,
	`due_on` text,
	`author` text,
	`author_account_id` text,
	`assignee` text,
	`project_id` text,
	CONSTRAINT `workspace_tasks_pk` PRIMARY KEY(`workspace_id`, `item_id`),
	CONSTRAINT `fk_workspace_tasks_workspace_id_item_id_workspace_items_workspace_id_id_fk` FOREIGN KEY (`workspace_id`,`item_id`) REFERENCES `workspace_items`(`workspace_id`,`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_workspace_tasks_workspace_id_project_id_workspace_task_projects_workspace_id_id_fk` FOREIGN KEY (`workspace_id`,`project_id`) REFERENCES `workspace_task_projects`(`workspace_id`,`id`),
	CONSTRAINT "workspace_tasks_status" CHECK("status" in ('not-started', 'in-progress', 'in-review', 'completed', 'canceled'))
);
--> statement-breakpoint
CREATE INDEX `workspace_task_projects_order` ON `workspace_task_projects` (`workspace_id`,`created_at`,`id`);
--> statement-breakpoint
-- Keep the existing account-keyed writers and Chat foreign keys during rollout.
-- Backfill by the immutable initial workspace mapping, never by current ownership.
INSERT INTO workspace_task_projects (workspace_id, id, name, repository_url, base_branch, created_at, description)
SELECT m.workspace_id, s.id, s.name, s.repository_url, s.base_branch, s.created_at, s.description
FROM task_projects s LEFT JOIN account_initial_workspaces m ON m.account_id = s.account_id;
--> statement-breakpoint
-- A legacy cross-account project reference is unavailable in the new scope.
INSERT INTO workspace_tasks (workspace_id, item_id, description, status, priority, due_on, author, author_account_id, assignee,
    project_id)
SELECT m.workspace_id, s.item_id, s.description, s.status, s.priority, s.due_on, s.author,
    CASE WHEN s.author IS NOT NULL THEN s.account_id END, s.assignee,
    (SELECT id FROM workspace_task_projects WHERE workspace_id = m.workspace_id AND id = s.project_id)
FROM tasks s LEFT JOIN account_initial_workspaces m ON m.account_id = s.account_id;
--> statement-breakpoint
INSERT INTO workspace_task_runs (workspace_id, task_id, id, claim_revision, assignment_request_revision, phase, started_at, updated_at,
    expires_at, finished_at, outcome, summary, reason, deployment_url, runner_account_id)
SELECT m.workspace_id, s.task_id, s.id, s.claim_revision, s.assignment_request_revision, s.phase, s.started_at,
    s.updated_at, s.expires_at, s.finished_at, s.outcome, s.summary, s.reason, s.deployment_url, s.account_id
FROM task_runs s LEFT JOIN account_initial_workspaces m ON m.account_id = s.account_id;
--> statement-breakpoint
-- Preserve exact object keys, including legacy uploads without an object ID.
INSERT INTO workspace_task_attachments (workspace_id, task_id, id, name, media_type, size, created_at, state, inline_delete_after, object_id,
    object_key, sha256)
SELECT m.workspace_id, s.task_id, s.id, s.name, s.media_type, s.size, s.created_at, s.state,
    s.inline_delete_after, s.object_id,
    'task-attachments/' || s.account_id || '/' || s.task_id || '/' || coalesce(s.object_id, s.id), s.sha256
FROM task_attachments s LEFT JOIN account_initial_workspaces m ON m.account_id = s.account_id;
--> statement-breakpoint
INSERT INTO workspace_task_attachment_drafts (workspace_id, task_id, id, name, media_type, size, created_at, state, object_id, object_key, sha256,
    author, author_account_id)
SELECT m.workspace_id, s.task_id, s.id, s.name, s.media_type, s.size, s.created_at, s.state, s.object_id,
    'task-attachments/' || s.account_id || '/' || s.task_id || '/' || s.object_id, s.sha256, s.author,
    s.account_id
FROM task_attachment_drafts s LEFT JOIN account_initial_workspaces m ON m.account_id = s.account_id;
--> statement-breakpoint
-- Legacy cleanup receipts can outlive the account and continue through the old collector.
INSERT INTO workspace_deleted_task_attachments (workspace_id, task_id, id, object_key, delete_after)
SELECT m.workspace_id, s.task_id, s.id, 'task-attachments/' || s.account_id || '/' || s.task_id || '/' || s.id,
    s.delete_after
FROM deleted_task_attachments s JOIN account_initial_workspaces m ON m.account_id = s.account_id;
--> statement-breakpoint
CREATE TRIGGER task_projects_workspace_insert AFTER INSERT ON task_projects
BEGIN
  INSERT INTO workspace_task_projects (workspace_id, id, name, repository_url, base_branch, created_at, description)
  VALUES ((SELECT workspace_id FROM account_initial_workspaces WHERE account_id = NEW.account_id), NEW.id, NEW.name,
    NEW.repository_url, NEW.base_branch, NEW.created_at, NEW.description);
END;
--> statement-breakpoint
CREATE TRIGGER task_projects_workspace_update AFTER UPDATE ON task_projects
BEGIN
  UPDATE workspace_task_projects SET name = NEW.name, repository_url = NEW.repository_url, base_branch = NEW.base_branch,
    created_at = NEW.created_at, description = NEW.description
  WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id)
    AND id = OLD.id;
END;
--> statement-breakpoint
CREATE TRIGGER task_projects_workspace_delete AFTER DELETE ON task_projects
BEGIN
  DELETE FROM workspace_task_projects WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id)
    AND id = OLD.id;
END;
--> statement-breakpoint
CREATE TRIGGER tasks_workspace_insert AFTER INSERT ON tasks
BEGIN
  INSERT INTO workspace_tasks (workspace_id, item_id, description, status, priority, due_on, author, author_account_id, assignee,
    project_id)
  VALUES ((SELECT workspace_id FROM account_initial_workspaces WHERE account_id = NEW.account_id), NEW.item_id,
    NEW.description, NEW.status, NEW.priority, NEW.due_on, NEW.author,
    CASE WHEN NEW.author IS NOT NULL THEN NEW.account_id END, NEW.assignee,
    (SELECT id FROM workspace_task_projects WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = NEW.account_id) AND id = NEW.project_id));
END;
--> statement-breakpoint
CREATE TRIGGER tasks_workspace_update AFTER UPDATE ON tasks
BEGIN
  UPDATE workspace_tasks SET description = NEW.description, status = NEW.status, priority = NEW.priority, due_on = NEW.due_on,
    author = NEW.author, author_account_id = CASE WHEN NEW.author IS NOT NULL THEN NEW.account_id END,
    assignee = NEW.assignee,
    project_id = (SELECT id FROM workspace_task_projects WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = NEW.account_id) AND id = NEW.project_id)
  WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id)
    AND item_id = OLD.item_id;
END;
--> statement-breakpoint
CREATE TRIGGER tasks_workspace_delete AFTER DELETE ON tasks
BEGIN
  DELETE FROM workspace_tasks WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id)
    AND item_id = OLD.item_id;
END;
--> statement-breakpoint
CREATE TRIGGER task_runs_workspace_insert AFTER INSERT ON task_runs
BEGIN
  INSERT INTO workspace_task_runs (workspace_id, task_id, id, claim_revision, assignment_request_revision, phase, started_at, updated_at,
    expires_at, finished_at, outcome, summary, reason, deployment_url, runner_account_id)
  VALUES ((SELECT workspace_id FROM account_initial_workspaces WHERE account_id = NEW.account_id), NEW.task_id,
    NEW.id, NEW.claim_revision, NEW.assignment_request_revision, NEW.phase, NEW.started_at, NEW.updated_at,
    NEW.expires_at, NEW.finished_at, NEW.outcome, NEW.summary, NEW.reason, NEW.deployment_url, NEW.account_id);
END;
--> statement-breakpoint
CREATE TRIGGER task_runs_workspace_update AFTER UPDATE ON task_runs
BEGIN
  UPDATE workspace_task_runs SET id = NEW.id, claim_revision = NEW.claim_revision,
    assignment_request_revision = NEW.assignment_request_revision, phase = NEW.phase,
    started_at = NEW.started_at, updated_at = NEW.updated_at, expires_at = NEW.expires_at,
    finished_at = NEW.finished_at, outcome = NEW.outcome, summary = NEW.summary, reason = NEW.reason,
    deployment_url = NEW.deployment_url, runner_account_id = NEW.account_id
  WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id)
    AND task_id = OLD.task_id;
END;
--> statement-breakpoint
CREATE TRIGGER task_runs_workspace_delete AFTER DELETE ON task_runs
BEGIN
  DELETE FROM workspace_task_runs WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id)
    AND task_id = OLD.task_id;
END;
--> statement-breakpoint
CREATE TRIGGER task_attachments_workspace_insert AFTER INSERT ON task_attachments
BEGIN
  INSERT INTO workspace_task_attachments (workspace_id, task_id, id, name, media_type, size, created_at, state, inline_delete_after, object_id,
    object_key, sha256)
  VALUES ((SELECT workspace_id FROM account_initial_workspaces WHERE account_id = NEW.account_id), NEW.task_id,
    NEW.id, NEW.name, NEW.media_type, NEW.size, NEW.created_at, NEW.state, NEW.inline_delete_after,
    NEW.object_id,
    'task-attachments/' || NEW.account_id || '/' || NEW.task_id || '/' || coalesce(NEW.object_id, NEW.id),
    NEW.sha256);
END;
--> statement-breakpoint
CREATE TRIGGER task_attachments_workspace_update AFTER UPDATE ON task_attachments
BEGIN
  UPDATE workspace_task_attachments SET name = NEW.name, media_type = NEW.media_type, size = NEW.size, created_at = NEW.created_at,
    state = NEW.state, inline_delete_after = NEW.inline_delete_after, object_id = NEW.object_id,
    object_key = 'task-attachments/' || NEW.account_id || '/' || NEW.task_id || '/' || coalesce(NEW.object_id, NEW.id),
    sha256 = NEW.sha256
  WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id)
    AND task_id = OLD.task_id AND id = OLD.id;
END;
--> statement-breakpoint
CREATE TRIGGER task_attachments_workspace_delete AFTER DELETE ON task_attachments
BEGIN
  DELETE FROM workspace_task_attachments WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id)
    AND task_id = OLD.task_id AND id = OLD.id;
END;
--> statement-breakpoint
CREATE TRIGGER task_attachment_drafts_workspace_insert AFTER INSERT ON task_attachment_drafts
BEGIN
  INSERT INTO workspace_task_attachment_drafts (workspace_id, task_id, id, name, media_type, size, created_at, state, object_id, object_key, sha256,
    author, author_account_id)
  VALUES ((SELECT workspace_id FROM account_initial_workspaces WHERE account_id = NEW.account_id), NEW.task_id,
    NEW.id, NEW.name, NEW.media_type, NEW.size, NEW.created_at, NEW.state, NEW.object_id,
    'task-attachments/' || NEW.account_id || '/' || NEW.task_id || '/' || NEW.object_id, NEW.sha256,
    NEW.author, NEW.account_id);
END;
--> statement-breakpoint
CREATE TRIGGER task_attachment_drafts_workspace_update AFTER UPDATE ON task_attachment_drafts
BEGIN
  UPDATE workspace_task_attachment_drafts SET name = NEW.name, media_type = NEW.media_type, size = NEW.size, created_at = NEW.created_at,
    state = NEW.state, object_id = NEW.object_id,
    object_key = 'task-attachments/' || NEW.account_id || '/' || NEW.task_id || '/' || NEW.object_id,
    sha256 = NEW.sha256, author = NEW.author, author_account_id = NEW.account_id
  WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id)
    AND task_id = OLD.task_id AND id = OLD.id;
END;
--> statement-breakpoint
CREATE TRIGGER task_attachment_drafts_workspace_delete AFTER DELETE ON task_attachment_drafts
BEGIN
  DELETE FROM workspace_task_attachment_drafts WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id)
    AND task_id = OLD.task_id AND id = OLD.id;
END;
--> statement-breakpoint
CREATE TRIGGER deleted_task_attachments_workspace_insert AFTER INSERT ON deleted_task_attachments
WHEN (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = NEW.account_id) IS NOT NULL
BEGIN
  INSERT INTO workspace_deleted_task_attachments (workspace_id, task_id, id, object_key, delete_after)
  VALUES ((SELECT workspace_id FROM account_initial_workspaces WHERE account_id = NEW.account_id), NEW.task_id,
    NEW.id, 'task-attachments/' || NEW.account_id || '/' || NEW.task_id || '/' || NEW.id, NEW.delete_after);
END;
--> statement-breakpoint
CREATE TRIGGER deleted_task_attachments_workspace_update AFTER UPDATE ON deleted_task_attachments
BEGIN
  UPDATE workspace_deleted_task_attachments SET object_key = 'task-attachments/' || NEW.account_id || '/' || NEW.task_id || '/' || NEW.id,
    delete_after = NEW.delete_after
  WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id)
    AND task_id = OLD.task_id AND id = OLD.id;
END;
--> statement-breakpoint
CREATE TRIGGER deleted_task_attachments_workspace_delete AFTER DELETE ON deleted_task_attachments
BEGIN
  DELETE FROM workspace_deleted_task_attachments WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id)
    AND task_id = OLD.task_id AND id = OLD.id;
END;
