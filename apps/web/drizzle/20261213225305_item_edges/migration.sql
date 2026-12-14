CREATE TABLE `item_edges` (
	`account_id` text NOT NULL,
	`kind` text NOT NULL,
	`source_id` text NOT NULL,
	`target_id` text NOT NULL,
	CONSTRAINT `item_edges_pk` PRIMARY KEY(`account_id`, `source_id`, `kind`, `target_id`),
	CONSTRAINT `fk_item_edges_account_id_source_id_items_account_id_id_fk` FOREIGN KEY (`account_id`,`source_id`) REFERENCES `items`(`account_id`,`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_item_edges_account_id_target_id_items_account_id_id_fk` FOREIGN KEY (`account_id`,`target_id`) REFERENCES `items`(`account_id`,`id`) ON DELETE CASCADE,
	CONSTRAINT "item_edges_kind" CHECK("kind" = 'dependency'),
	CONSTRAINT "item_edges_distinct" CHECK("source_id" <> "target_id")
);
--> statement-breakpoint
CREATE INDEX `item_edges_by_target` ON `item_edges` (`account_id`,`target_id`,`kind`,`source_id`);
--> statement-breakpoint
-- Each edge is its own key. Changing one is an unlink followed by a link.
CREATE TRIGGER item_edges_immutable BEFORE UPDATE ON item_edges
BEGIN
  SELECT RAISE(ABORT, 'Replace an edge by deleting and inserting it');
END;
--> statement-breakpoint
CREATE TRIGGER item_edges_dependency BEFORE INSERT ON item_edges
WHEN NEW.kind = 'dependency'
BEGIN
  SELECT RAISE(ABORT, 'Dependencies require two tasks')
  WHERE NOT EXISTS (SELECT 1 FROM items WHERE account_id = NEW.account_id AND id = NEW.source_id AND kind = 'task')
     OR NOT EXISTS (SELECT 1 FROM items WHERE account_id = NEW.account_id AND id = NEW.target_id AND kind = 'task');

  -- Follow prerequisites starting at the target. UNION visits a shared
  -- prerequisite only once. Skip a cycle inside the write so competing
  -- requests cannot both succeed. The batch checks the resulting edge.
  SELECT RAISE(IGNORE) WHERE EXISTS (
    WITH RECURSIVE prerequisites(id) AS (
      SELECT target_id FROM item_edges
      WHERE account_id = NEW.account_id AND source_id = NEW.target_id AND kind = NEW.kind
      UNION
      SELECT e.target_id FROM prerequisites p JOIN item_edges e
        ON e.account_id = NEW.account_id AND e.source_id = p.id AND e.kind = NEW.kind
    )
    SELECT 1 FROM prerequisites WHERE id = NEW.source_id
  );
END;
--> statement-breakpoint
CREATE TRIGGER item_edges_change_insert AFTER INSERT ON item_edges
BEGIN
  INSERT INTO item_changes (account_id, resource, id, second_id, version)
  VALUES (NEW.account_id, NEW.kind, NEW.source_id, NEW.target_id,
    (SELECT coalesce(max(version), 0) + 1 FROM item_changes WHERE account_id = NEW.account_id))
  ON CONFLICT (account_id, resource, id, second_id) DO UPDATE SET version = excluded.version;
END;
--> statement-breakpoint
CREATE TRIGGER item_edges_change_delete AFTER DELETE ON item_edges
WHEN EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id)
BEGIN
  UPDATE item_changes
  SET version = (SELECT max(version) + 1 FROM item_changes WHERE account_id = OLD.account_id)
  WHERE account_id = OLD.account_id AND resource = OLD.kind AND id = OLD.source_id AND second_id = OLD.target_id;
END;
