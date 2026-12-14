-- Valid tag IDs now publish through the item triggers alone. Leave every
-- historical 'tag' change in place, including tombstones and legacy IDs.
-- A missing item has no known date. A different kind with the same key
-- deliberately fails the insert instead of being reassigned.
INSERT INTO items (account_id, id, kind, title, revision, created_at, updated_at)
SELECT t.account_id, t.id, 'tag', t.name,
  lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) ||
    '-' || substr('89ab', (random() & 3) + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
  0, 0 FROM tags t
WHERE length(CAST(t.id AS BLOB)) = 36
  AND t.id GLOB '????????-????-4???-[89aAbB]???-????????????'
  AND length(replace(t.id, '-', '')) = 32
  AND replace(t.id, '-', '') NOT GLOB '*[^0-9a-fA-F]*'
  AND NOT EXISTS (
    SELECT 1 FROM items i WHERE i.account_id = t.account_id AND i.id = t.id AND i.kind = 'tag'
  );
--> statement-breakpoint
-- Repair stale titles only. An orphaned item has no authoritative name,
-- so the NOT NULL constraint on title aborts the upgrade for inspection.
UPDATE items SET
  title = (SELECT t.name FROM tags t WHERE t.account_id = items.account_id AND t.id = items.id),
  revision = lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) ||
    '-' || substr('89ab', (random() & 3) + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
  updated_at = max(updated_at + 1, CAST(unixepoch('subsec') * 1000 AS INTEGER))
WHERE kind = 'tag'
  AND length(CAST(id AS BLOB)) = 36
  AND id GLOB '????????-????-4???-[89aAbB]???-????????????'
  AND length(replace(id, '-', '')) = 32
  AND replace(id, '-', '') NOT GLOB '*[^0-9a-fA-F]*'
  AND NOT EXISTS (
    SELECT 1 FROM tags t WHERE t.account_id = items.account_id AND t.id = items.id AND t.name = items.title
  );
--> statement-breakpoint
-- A pre-existing item may never have received its own cursor key. Allocate
-- missing keys above each account's prior high-water mark, once per ID.
WITH missing AS MATERIALIZED (
  SELECT i.account_id, i.id,
    (SELECT coalesce(max(version), 0) FROM item_changes WHERE account_id = i.account_id) +
      row_number() OVER (PARTITION BY i.account_id ORDER BY i.id) AS version
  FROM items i
  WHERE i.kind = 'tag'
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
  INSERT INTO items (account_id, id, kind, title, revision, created_at, updated_at)
  VALUES (NEW.account_id, NEW.id, 'tag', NEW.name,
    lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) ||
      '-' || substr('89ab', (random() & 3) + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
    CAST(unixepoch('subsec') * 1000 AS INTEGER), CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
--> statement-breakpoint
DROP TRIGGER tags_change_update;
--> statement-breakpoint
CREATE TRIGGER tags_change_update AFTER UPDATE OF name ON tags
WHEN OLD.name IS NOT NEW.name
  AND length(CAST(NEW.id AS BLOB)) = 36
  AND NEW.id GLOB '????????-????-4???-[89aAbB]???-????????????'
  AND length(replace(NEW.id, '-', '')) = 32
  AND replace(NEW.id, '-', '') NOT GLOB '*[^0-9a-fA-F]*'
BEGIN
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
  AND length(CAST(OLD.id AS BLOB)) = 36
  AND OLD.id GLOB '????????-????-4???-[89aAbB]???-????????????'
  AND length(replace(OLD.id, '-', '')) = 32
  AND replace(OLD.id, '-', '') NOT GLOB '*[^0-9a-fA-F]*'
BEGIN
  DELETE FROM items WHERE account_id = OLD.account_id AND id = OLD.id AND kind = 'tag';
END;
