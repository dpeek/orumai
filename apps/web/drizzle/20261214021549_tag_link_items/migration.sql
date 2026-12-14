-- Publish tag and link items and their explicit relationships. Tags still
-- have a separate change key for the membership lookup by tag ID.
DROP TRIGGER items_change_insert;
--> statement-breakpoint
CREATE TRIGGER items_change_insert AFTER INSERT ON items
WHEN NEW.kind IN ('task', 'file', 'project', 'tag', 'link')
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
WHEN NEW.kind IN ('task', 'file', 'project', 'tag', 'link') AND (OLD.title IS NOT NEW.title OR OLD.updated_at IS NOT NEW.updated_at)
BEGIN
  UPDATE item_changes
  SET version = (SELECT max(version) + 1 FROM item_changes WHERE account_id = NEW.account_id)
  WHERE account_id = NEW.account_id AND resource = 'item' AND id = NEW.id;
END;
--> statement-breakpoint
DROP TRIGGER items_change_delete;
--> statement-breakpoint
CREATE TRIGGER items_change_delete AFTER DELETE ON items
WHEN OLD.kind IN ('task', 'file', 'project', 'tag', 'link') AND EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id)
BEGIN
  UPDATE item_changes
  SET version = (SELECT max(version) + 1 FROM item_changes WHERE account_id = OLD.account_id)
  WHERE account_id = OLD.account_id AND resource = 'item' AND id = OLD.id;
END;
--> statement-breakpoint
DROP TRIGGER item_relations_change_insert;
--> statement-breakpoint
CREATE TRIGGER item_relations_change_insert AFTER INSERT ON item_relations
WHEN EXISTS (SELECT 1 FROM items WHERE account_id = NEW.account_id AND id = NEW.first_id AND kind IN ('task', 'file', 'view', 'project', 'tag', 'link'))
  AND EXISTS (SELECT 1 FROM items WHERE account_id = NEW.account_id AND id = NEW.second_id AND kind IN ('task', 'file', 'view', 'project', 'tag', 'link'))
BEGIN
  INSERT INTO item_changes (account_id, resource, id, second_id, version)
  VALUES (NEW.account_id, 'related', NEW.first_id, NEW.second_id,
    (SELECT coalesce(max(version), 0) + 1 FROM item_changes WHERE account_id = NEW.account_id))
  ON CONFLICT (account_id, resource, id, second_id) DO UPDATE SET version = excluded.version;
END;
--> statement-breakpoint
-- Preserve original IDs and reject any same-account item collisions.
-- Only UUID v4 keys can enter the item API. Older keys stay in their
-- original tables. Tags have no historical timestamp, so use zero.
INSERT INTO items (account_id, id, kind, title, revision, created_at, updated_at)
SELECT account_id, id, 'tag', name,
  lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) ||
    '-' || substr('89ab', (random() & 3) + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
  0, 0 FROM tags
WHERE length(CAST(id AS BLOB)) = 36
  AND id GLOB '????????-????-4???-[89aAbB]???-????????????'
  AND length(replace(id, '-', '')) = 32
  AND replace(id, '-', '') NOT GLOB '*[^0-9a-fA-F]*';
--> statement-breakpoint
-- As in normalizeLinkUrl, remove only a bare HTTP(S) origin's final slash.
INSERT INTO items (account_id, id, kind, title, revision, created_at, updated_at)
SELECT owner_id, id, 'link',
  CASE WHEN (url LIKE 'http://_%/' OR url LIKE 'https://_%/')
      AND substr(url, instr(url, '://') + 3) NOT GLOB '*[/?#\ ]?*'
    THEN substr(url, 1, length(url) - 1) ELSE url END,
  lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) ||
    '-' || substr('89ab', (random() & 3) + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
  saved_at, saved_at FROM links
WHERE length(CAST(id AS BLOB)) = 36
  AND id GLOB '????????-????-4???-[89aAbB]???-????????????'
  AND length(replace(id, '-', '')) = 32
  AND replace(id, '-', '') NOT GLOB '*[^0-9a-fA-F]*';
--> statement-breakpoint
DROP TRIGGER tags_change_insert;
--> statement-breakpoint
CREATE TRIGGER tags_change_insert AFTER INSERT ON tags
WHEN length(CAST(NEW.id AS BLOB)) = 36
  AND NEW.id GLOB '????????-????-4???-[89aAbB]???-????????????'
  AND length(replace(NEW.id, '-', '')) = 32
  AND replace(NEW.id, '-', '') NOT GLOB '*[^0-9a-fA-F]*'
BEGIN
  SELECT RAISE(ABORT, 'Tag item ID is in use')
  WHERE EXISTS (SELECT 1 FROM items WHERE account_id = NEW.account_id AND id = NEW.id);
  INSERT INTO item_changes (account_id, resource, id, version)
  VALUES (NEW.account_id, 'tag', NEW.id,
    (SELECT coalesce(max(version), 0) + 1 FROM item_changes WHERE account_id = NEW.account_id))
  ON CONFLICT (account_id, resource, id, second_id) DO UPDATE SET version = excluded.version;
  INSERT INTO items (account_id, id, kind, title, revision, created_at, updated_at)
  VALUES (NEW.account_id, NEW.id, 'tag', NEW.name,
    lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) ||
    '-' || substr('89ab', (random() & 3) + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
    CAST(unixepoch('subsec') * 1000 AS INTEGER), CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
--> statement-breakpoint
CREATE TRIGGER tags_identity BEFORE UPDATE OF account_id, id ON tags
WHEN NEW.account_id IS NOT OLD.account_id OR NEW.id IS NOT OLD.id
BEGIN
  SELECT RAISE(ABORT, 'Cannot change tag identity');
END;
--> statement-breakpoint
DROP TRIGGER tags_change_update;
--> statement-breakpoint
CREATE TRIGGER tags_change_update AFTER UPDATE OF name ON tags
WHEN OLD.name IS NOT NEW.name
BEGIN
  UPDATE item_changes
  SET version = (SELECT max(version) + 1 FROM item_changes WHERE account_id = NEW.account_id)
  WHERE account_id = NEW.account_id AND resource = 'tag' AND id = NEW.id;
  UPDATE items SET title = NEW.name,
    revision = lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) ||
    '-' || substr('89ab', (random() & 3) + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
    updated_at = max(updated_at + 1, CAST(unixepoch('subsec') * 1000 AS INTEGER))
  WHERE account_id = NEW.account_id AND id = NEW.id AND kind = 'tag';
END;
--> statement-breakpoint
DROP TRIGGER tags_change_delete;
--> statement-breakpoint
CREATE TRIGGER tags_change_delete AFTER DELETE ON tags
WHEN EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id)
BEGIN
  UPDATE item_changes
  SET version = (SELECT max(version) + 1 FROM item_changes WHERE account_id = OLD.account_id)
  WHERE account_id = OLD.account_id AND resource = 'tag' AND id = OLD.id;
  DELETE FROM items WHERE account_id = OLD.account_id AND id = OLD.id AND kind = 'tag';
END;
--> statement-breakpoint
CREATE TRIGGER links_item_insert AFTER INSERT ON links
WHEN length(CAST(NEW.id AS BLOB)) = 36
  AND NEW.id GLOB '????????-????-4???-[89aAbB]???-????????????'
  AND length(replace(NEW.id, '-', '')) = 32
  AND replace(NEW.id, '-', '') NOT GLOB '*[^0-9a-fA-F]*'
BEGIN
  SELECT RAISE(ABORT, 'Link item ID is in use')
  WHERE EXISTS (SELECT 1 FROM items WHERE account_id = NEW.owner_id AND id = NEW.id);
  INSERT INTO items (account_id, id, kind, title, revision, created_at, updated_at)
  VALUES (NEW.owner_id, NEW.id, 'link',
    CASE WHEN (NEW.url LIKE 'http://_%/' OR NEW.url LIKE 'https://_%/')
      AND substr(NEW.url, instr(NEW.url, '://') + 3) NOT GLOB '*[/?#\ ]?*'
    THEN substr(NEW.url, 1, length(NEW.url) - 1) ELSE NEW.url END,
    lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) ||
    '-' || substr('89ab', (random() & 3) + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
    NEW.saved_at, NEW.saved_at);
END;
--> statement-breakpoint
CREATE TRIGGER links_identity BEFORE UPDATE OF owner_id, id ON links
WHEN NEW.owner_id IS NOT OLD.owner_id OR NEW.id IS NOT OLD.id
BEGIN
  SELECT RAISE(ABORT, 'Cannot change link identity');
END;
--> statement-breakpoint
CREATE TRIGGER links_item_update AFTER UPDATE OF url, saved_at ON links
WHEN NEW.url IS NOT OLD.url OR NEW.saved_at IS NOT OLD.saved_at
BEGIN
  UPDATE items SET title = CASE WHEN (NEW.url LIKE 'http://_%/' OR NEW.url LIKE 'https://_%/')
      AND substr(NEW.url, instr(NEW.url, '://') + 3) NOT GLOB '*[/?#\ ]?*'
    THEN substr(NEW.url, 1, length(NEW.url) - 1) ELSE NEW.url END,
    revision = lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) ||
    '-' || substr('89ab', (random() & 3) + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
    created_at = NEW.saved_at,
    updated_at = max(updated_at + 1, NEW.saved_at, CAST(unixepoch('subsec') * 1000 AS INTEGER))
  WHERE account_id = NEW.owner_id AND id = NEW.id AND kind = 'link';
END;
--> statement-breakpoint
CREATE TRIGGER links_item_delete AFTER DELETE ON links
BEGIN
  DELETE FROM items WHERE account_id = OLD.owner_id AND id = OLD.id AND kind = 'link';
END;
