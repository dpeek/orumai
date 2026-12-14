-- Fill any gaps for existing, readable files without moving good cursor
-- keys, copying object keys or changing the independent Files version.
WITH missing AS MATERIALIZED (
  SELECT i.account_id, i.id,
    (SELECT coalesce(max(version), 0) FROM item_changes WHERE account_id = i.account_id) +
      row_number() OVER (PARTITION BY i.account_id ORDER BY i.id) AS version
  FROM items i JOIN files f ON f.account_id = i.account_id AND f.item_id = i.id
  WHERE i.kind = 'file'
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
-- Document writes update file metadata and revision in the same batch.
-- Two writes can share a millisecond. The existing items_change_update
-- trigger already covers writes that change the title or modification time.
CREATE TRIGGER file_item_revision_change AFTER UPDATE OF revision, created_at ON items
WHEN NEW.kind = 'file'
  AND OLD.title IS NEW.title AND OLD.updated_at IS NEW.updated_at
  AND (OLD.revision IS NOT NEW.revision OR OLD.created_at IS NOT NEW.created_at)
BEGIN
  UPDATE item_changes
  SET version = (SELECT max(version) + 1 FROM item_changes WHERE account_id = NEW.account_id)
  WHERE account_id = NEW.account_id AND resource = 'item' AND id = NEW.id AND second_id = '';
END;
