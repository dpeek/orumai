-- Repair only missing publication keys for existing, same-account tasks
-- and projects. Leave malformed rows to the coverage check and fallback.
WITH missing AS MATERIALIZED (
  SELECT i.account_id, i.id,
    (SELECT coalesce(max(version), 0) FROM item_changes WHERE account_id = i.account_id) +
      row_number() OVER (PARTITION BY i.account_id ORDER BY i.id) AS version
  FROM items i
  WHERE ((i.kind = 'task' AND EXISTS (
      SELECT 1 FROM tasks t WHERE t.account_id = i.account_id AND t.item_id = i.id
    )) OR (i.kind = 'project' AND EXISTS (
      SELECT 1 FROM task_projects p WHERE p.account_id = i.account_id AND p.id = i.id
    )))
    AND length(CAST(i.id AS BLOB)) = 36
    AND i.id GLOB '????????-????-4???-[89aAbB]???-????????????'
    AND length(replace(i.id, '-', '')) = 32
    AND replace(i.id, '-', '') NOT GLOB '*[^0-9a-fA-F]*'
    AND NOT EXISTS (
      SELECT 1 FROM item_changes c WHERE c.account_id = i.account_id
        AND c.resource = 'item' AND c.id = i.id AND c.second_id = ''
    )
)
INSERT INTO item_changes (account_id, resource, id, version)
SELECT account_id, 'item', id, version FROM missing;
--> statement-breakpoint
-- Same-millisecond edits can leave both the title and update time intact.
-- Otherwise items_change_update already moves the key.
CREATE TRIGGER task_item_revision_change AFTER UPDATE OF revision, created_at ON items
WHEN NEW.kind IN ('task', 'project')
  AND OLD.title IS NEW.title AND OLD.updated_at IS NEW.updated_at
  AND (OLD.revision IS NOT NEW.revision OR OLD.created_at IS NOT NEW.created_at)
BEGIN
  UPDATE item_changes
  SET version = (SELECT max(version) + 1 FROM item_changes WHERE account_id = NEW.account_id)
  WHERE account_id = NEW.account_id AND resource = 'item' AND id = NEW.id AND second_id = '';
END;
--> statement-breakpoint
-- The task owns its project assignment. A project rename only publishes
-- the project, and editing membership only publishes the task.
CREATE TRIGGER task_details_change AFTER UPDATE ON tasks
WHEN OLD.description IS NOT NEW.description OR OLD.status IS NOT NEW.status
  OR OLD.priority IS NOT NEW.priority OR OLD.due_on IS NOT NEW.due_on
  OR OLD.author IS NOT NEW.author OR OLD.assignee IS NOT NEW.assignee
  OR OLD.project_id IS NOT NEW.project_id
BEGIN
  UPDATE item_changes
  SET version = (SELECT max(version) + 1 FROM item_changes WHERE account_id = NEW.account_id)
  WHERE account_id = NEW.account_id AND resource = 'item' AND id = NEW.item_id AND second_id = ''
    AND EXISTS (SELECT 1 FROM items WHERE account_id = NEW.account_id AND id = NEW.item_id AND kind = 'task');
END;
--> statement-breakpoint
-- Run events invalidate only the task. Neither the run ID nor any of the
-- runner's private claim fields are stored in the change log.
CREATE TRIGGER task_run_insert AFTER INSERT ON task_runs
BEGIN
  UPDATE item_changes
  SET version = (SELECT max(version) + 1 FROM item_changes WHERE account_id = NEW.account_id)
  WHERE account_id = NEW.account_id AND resource = 'item' AND id = NEW.task_id AND second_id = ''
    AND EXISTS (SELECT 1 FROM items WHERE account_id = NEW.account_id AND id = NEW.task_id AND kind = 'task');
END;
--> statement-breakpoint
-- Lease-only heartbeats change updated_at and expires_at. Deployment
-- heartbeats may also change visible progress and must then be published.
CREATE TRIGGER task_run_update AFTER UPDATE ON task_runs
WHEN OLD.id IS NOT NEW.id OR OLD.phase IS NOT NEW.phase
  OR OLD.started_at IS NOT NEW.started_at OR OLD.finished_at IS NOT NEW.finished_at
  OR OLD.outcome IS NOT NEW.outcome OR OLD.summary IS NOT NEW.summary
  OR OLD.reason IS NOT NEW.reason OR OLD.deployment_url IS NOT NEW.deployment_url
BEGIN
  UPDATE item_changes
  SET version = (SELECT max(version) + 1 FROM item_changes WHERE account_id = NEW.account_id)
  WHERE account_id = NEW.account_id AND resource = 'item' AND id = NEW.task_id AND second_id = ''
    AND EXISTS (SELECT 1 FROM items WHERE account_id = NEW.account_id AND id = NEW.task_id AND kind = 'task');
END;
--> statement-breakpoint
CREATE TRIGGER task_run_delete AFTER DELETE ON task_runs
BEGIN
  UPDATE item_changes
  SET version = (SELECT max(version) + 1 FROM item_changes WHERE account_id = OLD.account_id)
  WHERE account_id = OLD.account_id AND resource = 'item' AND id = OLD.task_id AND second_id = ''
    AND EXISTS (SELECT 1 FROM items WHERE account_id = OLD.account_id AND id = OLD.task_id AND kind = 'task');
END;
