CREATE TABLE `saved_views` (
	`account_id` text NOT NULL,
	`item_id` text NOT NULL,
	`definition` text NOT NULL,
	`deleted_receipt` text,
	CONSTRAINT `saved_views_pk` PRIMARY KEY(`account_id`, `item_id`),
	CONSTRAINT `fk_saved_views_account_id_item_id_items_account_id_id_fk` FOREIGN KEY (`account_id`,`item_id`) REFERENCES `items`(`account_id`,`id`) ON DELETE CASCADE
);
--> statement-breakpoint
-- Active views and undoable deletions keep their existing IDs and creation
-- times. An ID collision must fail this migration, never replace another item.
INSERT INTO items (account_id, id, kind, title, revision, created_at, updated_at)
SELECT account_id, id, 'view', name,
  lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) ||
    '-' || substr('89ab', (random() & 3) + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
  created_at, created_at FROM task_views;
--> statement-breakpoint
CREATE TRIGGER saved_views_require_view BEFORE INSERT ON saved_views
WHEN NOT EXISTS (SELECT 1 FROM items WHERE account_id = NEW.account_id AND id = NEW.item_id AND kind = 'view')
BEGIN
  SELECT RAISE(ABORT, 'Expected a view item');
END;
--> statement-breakpoint
CREATE TRIGGER saved_views_change_insert AFTER INSERT ON saved_views
WHEN NEW.deleted_receipt IS NULL
BEGIN
  INSERT INTO item_changes (account_id, resource, id, version)
  VALUES (NEW.account_id, 'item', NEW.item_id,
    (SELECT coalesce(max(version), 0) + 1 FROM item_changes WHERE account_id = NEW.account_id))
  ON CONFLICT (account_id, resource, id, second_id) DO UPDATE SET version = excluded.version;
END;
--> statement-breakpoint
CREATE TRIGGER saved_views_change_update AFTER UPDATE OF definition, deleted_receipt ON saved_views
WHEN OLD.definition IS NOT NEW.definition OR OLD.deleted_receipt IS NOT NEW.deleted_receipt
BEGIN
  INSERT INTO item_changes (account_id, resource, id, version)
  VALUES (NEW.account_id, 'item', NEW.item_id,
    (SELECT coalesce(max(version), 0) + 1 FROM item_changes WHERE account_id = NEW.account_id))
  ON CONFLICT (account_id, resource, id, second_id) DO UPDATE SET version = excluded.version;
END;
--> statement-breakpoint
CREATE TRIGGER view_items_change_update AFTER UPDATE OF title, updated_at, revision ON items
WHEN NEW.kind = 'view'
BEGIN
  UPDATE item_changes
  SET version = (SELECT max(version) + 1 FROM item_changes WHERE account_id = NEW.account_id)
  WHERE account_id = NEW.account_id AND resource = 'item' AND id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER saved_views_change_delete AFTER DELETE ON saved_views
WHEN EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id)
BEGIN
  UPDATE item_changes
  SET version = (SELECT max(version) + 1 FROM item_changes WHERE account_id = OLD.account_id)
  WHERE account_id = OLD.account_id AND resource = 'item' AND id = OLD.item_id;
END;
--> statement-breakpoint
DROP TRIGGER item_relations_change_insert;
--> statement-breakpoint
CREATE TRIGGER item_relations_change_insert AFTER INSERT ON item_relations
WHEN EXISTS (SELECT 1 FROM items WHERE account_id = NEW.account_id AND id = NEW.first_id AND kind IN ('task', 'file', 'view'))
  AND EXISTS (SELECT 1 FROM items WHERE account_id = NEW.account_id AND id = NEW.second_id AND kind IN ('task', 'file', 'view'))
BEGIN
  INSERT INTO item_changes (account_id, resource, id, second_id, version)
  VALUES (NEW.account_id, 'related', NEW.first_id, NEW.second_id,
    (SELECT coalesce(max(version), 0) + 1 FROM item_changes WHERE account_id = NEW.account_id))
  ON CONFLICT (account_id, resource, id, second_id) DO UPDATE SET version = excluded.version;
END;
--> statement-breakpoint
-- An undoable deletion hides, but retains, links. Re-emit only already
-- indexed pairs so clients see the same changes as on unlink and relink.
CREATE TRIGGER saved_views_change_links AFTER UPDATE OF deleted_receipt ON saved_views
WHEN (NEW.deleted_receipt IS NULL) <> (OLD.deleted_receipt IS NULL)
BEGIN
  INSERT INTO item_changes (account_id, resource, id, second_id, version)
  SELECT r.account_id, 'related', r.first_id, r.second_id,
    (SELECT max(version) FROM item_changes WHERE account_id = NEW.account_id) +
      row_number() OVER (ORDER BY r.first_id, r.second_id)
  FROM item_relations r JOIN item_changes c
    ON c.account_id = r.account_id AND c.resource = 'related' AND c.id = r.first_id AND c.second_id = r.second_id
  WHERE r.account_id = NEW.account_id AND (r.first_id = NEW.item_id OR r.second_id = NEW.item_id)
  ON CONFLICT (account_id, resource, id, second_id) DO UPDATE SET version = excluded.version;
END;
--> statement-breakpoint
INSERT INTO saved_views (account_id, item_id, definition, deleted_receipt)
SELECT account_id, id, json_object(
  'source', 'tasks',
  'query', json_object('filters', json(filters)),
  'sort', sort,
  'layout', 'table',
  'grouped', json('false'),
  'columns', json_array('activity', 'title', 'status', 'priority', 'assignee', 'tagIds', 'updated')
), deleted_receipt
FROM task_views;
--> statement-breakpoint
-- The previous Worker uses INSERT ... ON CONFLICT ... RETURNING, which
-- SQLite cannot run against a view. Keep its original table during rollout.
-- All writes below are in the caller's transaction. Mirror only task views.
CREATE TRIGGER legacy_task_views_insert AFTER INSERT ON task_views
WHEN NOT EXISTS (
  SELECT 1 FROM saved_views WHERE account_id = NEW.account_id AND item_id = NEW.id
    AND json_extract(definition, '$.source') = 'tasks'
)
BEGIN
  SELECT RAISE(ABORT, 'Task view ID already in use')
    WHERE EXISTS (SELECT 1 FROM items WHERE account_id = NEW.account_id AND id = NEW.id);
  INSERT INTO items (account_id, id, kind, title, revision, created_at, updated_at)
  VALUES (NEW.account_id, NEW.id, 'view', NEW.name,
    lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) ||
      '-' || substr('89ab', (random() & 3) + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
    NEW.created_at, NEW.created_at);
  INSERT INTO saved_views (account_id, item_id, definition, deleted_receipt)
  VALUES (NEW.account_id, NEW.id, json_object(
    'source', 'tasks',
    'query', json_object('filters', json(NEW.filters)),
    'sort', NEW.sort,
    'layout', 'table',
    'grouped', json('false'),
    'columns', json_array('activity', 'title', 'status', 'priority', 'assignee', 'tagIds', 'updated')
  ), NEW.deleted_receipt);
END;
--> statement-breakpoint
-- Ignore writes that already match the shared record. In particular, never
-- rotate the revision issued by the new Worker when mirroring its edit.
CREATE TRIGGER legacy_task_views_update AFTER UPDATE ON task_views
WHEN EXISTS (
  SELECT 1 FROM saved_views v JOIN items i ON i.account_id = v.account_id AND i.id = v.item_id
  WHERE i.account_id = NEW.account_id AND i.id = NEW.id AND i.kind = 'view'
    AND json_extract(v.definition, '$.source') = 'tasks'
    AND (i.title IS NOT NEW.name OR v.deleted_receipt IS NOT NEW.deleted_receipt
      OR json_extract(v.definition, '$.query.filters') IS NOT json(NEW.filters)
      OR json_extract(v.definition, '$.sort') IS NOT NEW.sort)
)
BEGIN
  UPDATE items SET title = NEW.name, updated_at = max(updated_at + 1, unixepoch('subsec') * 1000),
    revision = lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) ||
      '-' || substr('89ab', (random() & 3) + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))
  WHERE account_id = NEW.account_id AND id = NEW.id;
  UPDATE saved_views SET deleted_receipt = NEW.deleted_receipt,
    definition = json_set(definition, '$.query.filters', json(NEW.filters), '$.sort', NEW.sort)
  WHERE account_id = NEW.account_id AND item_id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER legacy_task_views_delete AFTER DELETE ON task_views
WHEN EXISTS (
  SELECT 1 FROM saved_views WHERE account_id = OLD.account_id AND item_id = OLD.id
    AND json_extract(definition, '$.source') = 'tasks'
)
BEGIN
  DELETE FROM items WHERE account_id = OLD.account_id AND id = OLD.id AND kind = 'view';
END;
--> statement-breakpoint
CREATE TRIGGER saved_views_legacy_insert AFTER INSERT ON saved_views
WHEN json_extract(NEW.definition, '$.source') = 'tasks'
  AND NOT EXISTS (SELECT 1 FROM task_views WHERE account_id = NEW.account_id AND id = NEW.item_id)
BEGIN
  INSERT INTO task_views (account_id, id, name, created_at, filters, sort, deleted_receipt)
  SELECT account_id, id, title, created_at, json_extract(NEW.definition, '$.query.filters'),
    json_extract(NEW.definition, '$.sort'), NEW.deleted_receipt
  FROM items WHERE account_id = NEW.account_id AND id = NEW.item_id;
END;
--> statement-breakpoint
CREATE TRIGGER view_items_legacy_title AFTER UPDATE OF title ON items
WHEN NEW.kind = 'view' AND OLD.title IS NOT NEW.title
BEGIN
  UPDATE task_views SET name = NEW.title
  WHERE account_id = NEW.account_id AND id = NEW.id AND name IS NOT NEW.title;
END;
--> statement-breakpoint
CREATE TRIGGER saved_views_legacy_update AFTER UPDATE ON saved_views
WHEN json_extract(NEW.definition, '$.source') = 'tasks'
BEGIN
  UPDATE task_views SET filters = json_extract(NEW.definition, '$.query.filters'),
    sort = json_extract(NEW.definition, '$.sort'), deleted_receipt = NEW.deleted_receipt
  WHERE account_id = NEW.account_id AND id = NEW.item_id
    AND (deleted_receipt IS NOT NEW.deleted_receipt
      OR json(filters) IS NOT json_extract(NEW.definition, '$.query.filters')
      OR sort IS NOT json_extract(NEW.definition, '$.sort'));
END;
--> statement-breakpoint
CREATE TRIGGER saved_views_legacy_delete AFTER DELETE ON saved_views
WHEN json_extract(OLD.definition, '$.source') = 'tasks'
BEGIN
  DELETE FROM task_views WHERE account_id = OLD.account_id AND id = OLD.item_id;
END;
