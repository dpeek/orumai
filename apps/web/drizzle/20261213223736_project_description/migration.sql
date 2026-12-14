ALTER TABLE `task_projects` ADD `description` text DEFAULT '' NOT NULL;
--> statement-breakpoint
-- Editing a description advances the project's revision and timestamp.
-- The text stays in task_projects, outside the shared index.
DROP TRIGGER task_projects_item_update;
--> statement-breakpoint
CREATE TRIGGER task_projects_item_update AFTER UPDATE OF name, repository_url, base_branch, description ON task_projects
WHEN NEW.name IS NOT OLD.name OR NEW.repository_url IS NOT OLD.repository_url
  OR NEW.base_branch IS NOT OLD.base_branch OR NEW.description IS NOT OLD.description
BEGIN
  UPDATE items SET title = NEW.name,
    revision = lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) ||
      '-' || substr('89ab', (random() & 3) + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
    updated_at = max(updated_at + 1, CAST(unixepoch('subsec') * 1000 AS INTEGER))
  WHERE account_id = NEW.account_id AND id = NEW.id AND kind = 'project';
END;
