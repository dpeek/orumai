-- Project titles follow the same account cursor as task and file titles.
DROP TRIGGER items_change_insert;
--> statement-breakpoint
CREATE TRIGGER items_change_insert AFTER INSERT ON items
WHEN NEW.kind IN ('task', 'file', 'project')
BEGIN
  INSERT INTO item_changes (account_id, resource, id, version)
  VALUES (NEW.account_id, 'item', NEW.id,
    (SELECT coalesce(max(version), 0) + 1 FROM item_changes WHERE account_id = NEW.account_id))
  ON CONFLICT (account_id, resource, id, second_id) DO UPDATE SET version = excluded.version;
END;
--> statement-breakpoint
DROP TRIGGER items_change_update;
--> statement-breakpoint
CREATE TRIGGER items_change_update AFTER UPDATE OF title, updated_at ON items
WHEN NEW.kind IN ('task', 'file', 'project') AND (OLD.title IS NOT NEW.title OR OLD.updated_at IS NOT NEW.updated_at)
BEGIN
  UPDATE item_changes
  SET version = (SELECT max(version) + 1 FROM item_changes WHERE account_id = NEW.account_id)
  WHERE account_id = NEW.account_id AND resource = 'item' AND id = NEW.id;
END;
--> statement-breakpoint
DROP TRIGGER items_change_delete;
--> statement-breakpoint
CREATE TRIGGER items_change_delete AFTER DELETE ON items
WHEN OLD.kind IN ('task', 'file', 'project') AND EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id)
BEGIN
  UPDATE item_changes
  SET version = (SELECT max(version) + 1 FROM item_changes WHERE account_id = OLD.account_id)
  WHERE account_id = OLD.account_id AND resource = 'item' AND id = OLD.id;
END;
--> statement-breakpoint
DROP TRIGGER item_relations_change_insert;
--> statement-breakpoint
CREATE TRIGGER item_relations_change_insert AFTER INSERT ON item_relations
WHEN EXISTS (SELECT 1 FROM items WHERE account_id = NEW.account_id AND id = NEW.first_id AND kind IN ('task', 'file', 'view', 'project'))
  AND EXISTS (SELECT 1 FROM items WHERE account_id = NEW.account_id AND id = NEW.second_id AND kind IN ('task', 'file', 'view', 'project'))
BEGIN
  INSERT INTO item_changes (account_id, resource, id, second_id, version)
  VALUES (NEW.account_id, 'related', NEW.first_id, NEW.second_id,
    (SELECT coalesce(max(version), 0) + 1 FROM item_changes WHERE account_id = NEW.account_id))
  ON CONFLICT (account_id, resource, id, second_id) DO UPDATE SET version = excluded.version;
END;
--> statement-breakpoint
-- Keep the existing project keys, memberships and chat foreign keys. A plain
-- insert deliberately aborts the migration if another item owns this key.
INSERT INTO items (account_id, id, kind, title, revision, created_at, updated_at)
SELECT account_id, id, 'project', name,
  lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) ||
    '-' || substr('89ab', (random() & 3) + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
  created_at, created_at FROM task_projects;
--> statement-breakpoint
-- Project details remain authoritative. Only the name is copied, including
-- when a project is inserted by an older writer during the rollout.
CREATE TRIGGER task_projects_item_insert AFTER INSERT ON task_projects
BEGIN
  SELECT RAISE(ABORT, 'Project item ID is in use')
  WHERE EXISTS (SELECT 1 FROM items WHERE account_id = NEW.account_id AND id = NEW.id);
  INSERT INTO items (account_id, id, kind, title, revision, created_at, updated_at)
  VALUES (NEW.account_id, NEW.id, 'project', NEW.name,
    lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) ||
      '-' || substr('89ab', (random() & 3) + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
    NEW.created_at, NEW.created_at);
END;
--> statement-breakpoint
CREATE TRIGGER task_projects_identity BEFORE UPDATE OF account_id, id ON task_projects
WHEN NEW.account_id IS NOT OLD.account_id OR NEW.id IS NOT OLD.id
BEGIN
  SELECT RAISE(ABORT, 'Cannot change project identity');
END;
--> statement-breakpoint
CREATE TRIGGER task_projects_item_update AFTER UPDATE OF name, repository_url, base_branch ON task_projects
WHEN NEW.name IS NOT OLD.name OR NEW.repository_url IS NOT OLD.repository_url OR NEW.base_branch IS NOT OLD.base_branch
BEGIN
  UPDATE items SET title = NEW.name,
    revision = lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) ||
      '-' || substr('89ab', (random() & 3) + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
    updated_at = max(updated_at + 1, CAST(unixepoch('subsec') * 1000 AS INTEGER))
  WHERE account_id = NEW.account_id AND id = NEW.id AND kind = 'project';
END;
--> statement-breakpoint
CREATE TRIGGER task_projects_item_delete AFTER DELETE ON task_projects
BEGIN
  DELETE FROM items WHERE account_id = OLD.account_id AND id = OLD.id AND kind = 'project';
END;
