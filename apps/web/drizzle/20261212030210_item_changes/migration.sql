CREATE TABLE `item_changes` (
	`account_id` text NOT NULL,
	`resource` text NOT NULL,
	`id` text NOT NULL,
	`second_id` text DEFAULT '' NOT NULL,
	`version` integer NOT NULL,
	CONSTRAINT `item_changes_pk` PRIMARY KEY(`account_id`, `resource`, `id`, `second_id`),
	CONSTRAINT `fk_item_changes_account_id_accounts_id_fk` FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `item_changes_version` ON `item_changes` (`account_id`,`version`);
--> statement-breakpoint
-- A key moves to the end of this account's index on each change. Removed
-- keys remain so a returning client can delete old values. No item data
-- needs copying and the maximum version never decreases.
WITH keys(account_id, resource, id, second_id) AS (
  SELECT account_id, 'item', id, '' FROM items WHERE kind IN ('task', 'file')
  UNION ALL
  SELECT account_id, 'tag', id, '' FROM tags
  UNION ALL
  SELECT r.account_id, 'related', r.first_id, r.second_id
  FROM item_relations r
  JOIN items a ON a.account_id = r.account_id AND a.id = r.first_id
  JOIN items b ON b.account_id = r.account_id AND b.id = r.second_id
  WHERE a.kind IN ('task', 'file') AND b.kind IN ('task', 'file')
)
INSERT INTO item_changes (account_id, resource, id, second_id, version)
SELECT account_id, resource, id, second_id,
  row_number() OVER (PARTITION BY account_id ORDER BY resource, id, second_id)
FROM keys;
--> statement-breakpoint
CREATE TRIGGER items_change_insert AFTER INSERT ON items
WHEN NEW.kind IN ('task', 'file')
BEGIN
  INSERT INTO item_changes (account_id, resource, id, version)
  VALUES (NEW.account_id, 'item', NEW.id,
    (SELECT coalesce(max(version), 0) + 1 FROM item_changes WHERE account_id = NEW.account_id))
  ON CONFLICT (account_id, resource, id, second_id) DO UPDATE SET version = excluded.version;
END;
--> statement-breakpoint
CREATE TRIGGER items_change_update AFTER UPDATE OF title, updated_at ON items
WHEN NEW.kind IN ('task', 'file') AND (OLD.title IS NOT NEW.title OR OLD.updated_at IS NOT NEW.updated_at)
BEGIN
  UPDATE item_changes
  SET version = (SELECT max(version) + 1 FROM item_changes WHERE account_id = NEW.account_id)
  WHERE account_id = NEW.account_id AND resource = 'item' AND id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER items_change_delete AFTER DELETE ON items
WHEN OLD.kind IN ('task', 'file') AND EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id)
BEGIN
  UPDATE item_changes
  SET version = (SELECT max(version) + 1 FROM item_changes WHERE account_id = OLD.account_id)
  WHERE account_id = OLD.account_id AND resource = 'item' AND id = OLD.id;
END;
--> statement-breakpoint
CREATE TRIGGER tags_change_insert AFTER INSERT ON tags
BEGIN
  INSERT INTO item_changes (account_id, resource, id, version)
  VALUES (NEW.account_id, 'tag', NEW.id,
    (SELECT coalesce(max(version), 0) + 1 FROM item_changes WHERE account_id = NEW.account_id))
  ON CONFLICT (account_id, resource, id, second_id) DO UPDATE SET version = excluded.version;
END;
--> statement-breakpoint
CREATE TRIGGER tags_change_update AFTER UPDATE OF name ON tags
WHEN OLD.name IS NOT NEW.name
BEGIN
  UPDATE item_changes
  SET version = (SELECT max(version) + 1 FROM item_changes WHERE account_id = NEW.account_id)
  WHERE account_id = NEW.account_id AND resource = 'tag' AND id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER tags_change_delete AFTER DELETE ON tags
WHEN EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id)
BEGIN
  UPDATE item_changes
  SET version = (SELECT max(version) + 1 FROM item_changes WHERE account_id = OLD.account_id)
  WHERE account_id = OLD.account_id AND resource = 'tag' AND id = OLD.id;
END;
--> statement-breakpoint
-- Membership changes invalidate only the indexed item. On cascading tag
-- deletion its edit revision and modification time deliberately stay put.
CREATE TRIGGER item_tags_change_insert AFTER INSERT ON item_tags
WHEN EXISTS (SELECT 1 FROM items WHERE account_id = NEW.account_id AND id = NEW.item_id AND kind IN ('task', 'file'))
BEGIN
  UPDATE item_changes
  SET version = (SELECT max(version) + 1 FROM item_changes WHERE account_id = NEW.account_id)
  WHERE account_id = NEW.account_id AND resource = 'item' AND id = NEW.item_id;
END;
--> statement-breakpoint
CREATE TRIGGER item_tags_change_delete AFTER DELETE ON item_tags
WHEN EXISTS (SELECT 1 FROM items WHERE account_id = OLD.account_id AND id = OLD.item_id AND kind IN ('task', 'file'))
BEGIN
  UPDATE item_changes
  SET version = (SELECT max(version) + 1 FROM item_changes WHERE account_id = OLD.account_id)
  WHERE account_id = OLD.account_id AND resource = 'item' AND id = OLD.item_id;
END;
--> statement-breakpoint
CREATE TRIGGER item_relations_change_insert AFTER INSERT ON item_relations
WHEN EXISTS (SELECT 1 FROM items WHERE account_id = NEW.account_id AND id = NEW.first_id AND kind IN ('task', 'file'))
  AND EXISTS (SELECT 1 FROM items WHERE account_id = NEW.account_id AND id = NEW.second_id AND kind IN ('task', 'file'))
BEGIN
  INSERT INTO item_changes (account_id, resource, id, second_id, version)
  VALUES (NEW.account_id, 'related', NEW.first_id, NEW.second_id,
    (SELECT coalesce(max(version), 0) + 1 FROM item_changes WHERE account_id = NEW.account_id))
  ON CONFLICT (account_id, resource, id, second_id) DO UPDATE SET version = excluded.version;
END;
--> statement-breakpoint
-- Cascade deletes can run after one endpoint has disappeared. Only advance
-- pairs already known to the account, without exposing any other item IDs.
CREATE TRIGGER item_relations_change_delete AFTER DELETE ON item_relations
WHEN EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id)
BEGIN
  UPDATE item_changes
  SET version = (SELECT max(version) + 1 FROM item_changes WHERE account_id = OLD.account_id)
  WHERE account_id = OLD.account_id AND resource = 'related' AND id = OLD.first_id AND second_id = OLD.second_id;
END;
