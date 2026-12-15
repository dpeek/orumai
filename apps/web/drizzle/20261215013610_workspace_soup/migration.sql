CREATE TABLE `workspace_item_changes` (
	`workspace_id` text NOT NULL,
	`resource` text NOT NULL,
	`id` text NOT NULL,
	`second_id` text DEFAULT '' NOT NULL,
	`version` integer NOT NULL,
	CONSTRAINT `workspace_item_changes_pk` PRIMARY KEY(`workspace_id`, `resource`, `id`, `second_id`),
	CONSTRAINT `fk_workspace_item_changes_workspace_id_teams_id_fk` FOREIGN KEY (`workspace_id`) REFERENCES `teams`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `workspace_item_edges` (
	`workspace_id` text NOT NULL,
	`kind` text NOT NULL,
	`source_id` text NOT NULL,
	`target_id` text NOT NULL,
	CONSTRAINT `workspace_item_edges_pk` PRIMARY KEY(`workspace_id`, `source_id`, `kind`, `target_id`),
	CONSTRAINT `fk_workspace_item_edges_workspace_id_source_id_workspace_items_workspace_id_id_fk` FOREIGN KEY (`workspace_id`,`source_id`) REFERENCES `workspace_items`(`workspace_id`,`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_workspace_item_edges_workspace_id_target_id_workspace_items_workspace_id_id_fk` FOREIGN KEY (`workspace_id`,`target_id`) REFERENCES `workspace_items`(`workspace_id`,`id`) ON DELETE CASCADE,
	CONSTRAINT "workspace_item_edges_kind" CHECK("kind" = 'dependency'),
	CONSTRAINT "workspace_item_edges_distinct" CHECK("source_id" <> "target_id")
);
--> statement-breakpoint
CREATE TABLE `workspace_item_relations` (
	`workspace_id` text NOT NULL,
	`first_id` text NOT NULL,
	`second_id` text NOT NULL,
	CONSTRAINT `workspace_item_relations_pk` PRIMARY KEY(`workspace_id`, `first_id`, `second_id`),
	CONSTRAINT `fk_workspace_item_relations_workspace_id_first_id_workspace_items_workspace_id_id_fk` FOREIGN KEY (`workspace_id`,`first_id`) REFERENCES `workspace_items`(`workspace_id`,`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_workspace_item_relations_workspace_id_second_id_workspace_items_workspace_id_id_fk` FOREIGN KEY (`workspace_id`,`second_id`) REFERENCES `workspace_items`(`workspace_id`,`id`) ON DELETE CASCADE,
	CONSTRAINT "workspace_item_relations_order" CHECK("first_id" < "second_id")
);
--> statement-breakpoint
CREATE TABLE `workspace_item_tags` (
	`workspace_id` text NOT NULL,
	`item_id` text NOT NULL,
	`tag_id` text NOT NULL,
	CONSTRAINT `workspace_item_tags_pk` PRIMARY KEY(`workspace_id`, `item_id`, `tag_id`),
	CONSTRAINT `fk_workspace_item_tags_workspace_id_item_id_workspace_items_workspace_id_id_fk` FOREIGN KEY (`workspace_id`,`item_id`) REFERENCES `workspace_items`(`workspace_id`,`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_workspace_item_tags_workspace_id_tag_id_workspace_tags_workspace_id_id_fk` FOREIGN KEY (`workspace_id`,`tag_id`) REFERENCES `workspace_tags`(`workspace_id`,`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `workspace_tags` (
	`workspace_id` text NOT NULL,
	`id` text NOT NULL,
	`name` text NOT NULL,
	`name_key` text NOT NULL,
	CONSTRAINT `workspace_tags_pk` PRIMARY KEY(`workspace_id`, `id`),
	CONSTRAINT `fk_workspace_tags_workspace_id_teams_id_fk` FOREIGN KEY (`workspace_id`) REFERENCES `teams`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_item_changes_version` ON `workspace_item_changes` (`workspace_id`,`version`);
--> statement-breakpoint
CREATE INDEX `workspace_item_edges_by_target` ON `workspace_item_edges` (`workspace_id`,`target_id`,`kind`,`source_id`);
--> statement-breakpoint
CREATE INDEX `workspace_item_relations_by_second` ON `workspace_item_relations` (`workspace_id`,`second_id`,`first_id`);
--> statement-breakpoint
CREATE INDEX `workspace_item_tags_by_tag` ON `workspace_item_tags` (`workspace_id`,`tag_id`,`item_id`);
--> statement-breakpoint
CREATE INDEX `workspace_items_kind_updated` ON `workspace_items` (`workspace_id`,`kind`,`updated_at`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_tags_name` ON `workspace_tags` (`workspace_id`,`name_key`);
--> statement-breakpoint
-- The preceding release reserves workspace_items but never writes it.
-- Reject an unexpected destination or an incomplete/invalid mapping. LEFT
-- JOINs in the copy also make unmapped source rows fail the NOT NULL constraint.
INSERT INTO workspace_items (workspace_id, id, kind, title, revision, created_at, updated_at)
SELECT NULL, '', '', '', '', 0, 0
WHERE EXISTS (SELECT 1 FROM workspace_items)
   OR EXISTS (
     SELECT 1 FROM accounts a
     LEFT JOIN account_initial_workspaces m ON m.account_id = a.id
     LEFT JOIN teams t ON t.id = m.workspace_id
     WHERE t.owner_id IS NOT a.id
        OR EXISTS (SELECT 1 FROM team_memberships r WHERE r.team_id = m.workspace_id)
   );
--> statement-breakpoint
INSERT INTO workspace_items (workspace_id, id, kind, title, revision, created_at, updated_at)
SELECT m.workspace_id, s.id, s.kind, s.title, s.revision, s.created_at, s.updated_at
FROM items s LEFT JOIN account_initial_workspaces m ON m.account_id = s.account_id WHERE s.kind <> 'mail-conversation';
--> statement-breakpoint
INSERT INTO workspace_tags (workspace_id, id, name, name_key)
SELECT m.workspace_id, s.id, s.name, s.name_key
FROM tags s LEFT JOIN account_initial_workspaces m ON m.account_id = s.account_id;
--> statement-breakpoint
INSERT INTO workspace_item_tags (workspace_id, item_id, tag_id)
SELECT m.workspace_id, s.item_id, s.tag_id
FROM item_tags s LEFT JOIN account_initial_workspaces m ON m.account_id = s.account_id
WHERE NOT EXISTS (SELECT 1 FROM items i WHERE i.account_id = s.account_id
    AND i.id = s.item_id AND i.kind = 'mail-conversation');
--> statement-breakpoint
INSERT INTO workspace_item_relations (workspace_id, first_id, second_id)
SELECT m.workspace_id, s.first_id, s.second_id
FROM item_relations s LEFT JOIN account_initial_workspaces m ON m.account_id = s.account_id
WHERE NOT EXISTS (SELECT 1 FROM items i WHERE i.account_id = s.account_id
    AND i.id IN (s.first_id, s.second_id) AND i.kind = 'mail-conversation');
--> statement-breakpoint
INSERT INTO workspace_item_edges (workspace_id, kind, source_id, target_id)
SELECT m.workspace_id, s.kind, s.source_id, s.target_id
FROM item_edges s LEFT JOIN account_initial_workspaces m ON m.account_id = s.account_id;
--> statement-breakpoint
INSERT INTO workspace_item_changes (workspace_id, resource, id, second_id, version)
SELECT m.workspace_id, s.resource, s.id, s.second_id, s.version
FROM item_changes s LEFT JOIN account_initial_workspaces m ON m.account_id = s.account_id;
--> statement-breakpoint
-- The previous Worker deletes teams before accounts. Allow its deletion
-- manifest to retire the initial workspace, keeping the existing guard for
-- other populated workspaces and accepted members.
DROP TRIGGER protect_owned_workspaces_on_account_deletion;
--> statement-breakpoint
CREATE TRIGGER protect_owned_workspaces_on_account_deletion
BEFORE INSERT ON account_deletions
WHEN EXISTS (
  SELECT 1 FROM teams t WHERE t.owner_id = NEW.account_id AND (
    (EXISTS (SELECT 1 FROM workspace_items i WHERE i.workspace_id = t.id)
      AND NOT EXISTS (
        SELECT 1 FROM account_initial_workspaces m
        WHERE m.workspace_id = t.id AND m.account_id = NEW.account_id
      ))
    OR EXISTS (
      SELECT 1 FROM team_memberships m WHERE m.team_id = t.id
        AND m.account_id <> NEW.account_id AND m.accepted_at IS NOT NULL
    )
  )
)
BEGIN
  SELECT RAISE(ABORT, 'Account owns a shared or populated workspace');
END;
--> statement-breakpoint
CREATE TRIGGER delete_initial_workspace_items
BEFORE DELETE ON teams
WHEN EXISTS (SELECT 1 FROM account_initial_workspaces WHERE workspace_id = OLD.id)
BEGIN
  DELETE FROM workspace_items WHERE workspace_id = OLD.id;
END;
--> statement-breakpoint
CREATE TRIGGER keep_initial_workspace_mapping
BEFORE UPDATE ON account_initial_workspaces
WHEN NEW.account_id IS NOT OLD.account_id OR NEW.workspace_id IS NOT OLD.workspace_id
BEGIN
  SELECT RAISE(ABORT, 'Initial workspace mapping is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER keep_initial_workspace_mapping_until_deletion
BEFORE DELETE ON account_initial_workspaces
WHEN EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id)
  AND EXISTS (SELECT 1 FROM teams WHERE id = OLD.workspace_id)
BEGIN
  SELECT RAISE(ABORT, 'Initial workspace mapping is required');
END;
--> statement-breakpoint
-- Old and current Workers use the same account-keyed write entry point
-- for initial workspaces. Keep the detailed foreign keys and existing
-- publication triggers intact. Copy each change key with its original
-- version, including changes emitted by detail and compatibility triggers.
CREATE TRIGGER items_workspace_insert AFTER INSERT ON items
WHEN NEW.kind <> 'mail-conversation'
BEGIN
  INSERT INTO workspace_items (workspace_id, id, kind, title, revision, created_at, updated_at)
  VALUES ((SELECT workspace_id FROM account_initial_workspaces WHERE account_id = NEW.account_id), NEW.id, NEW.kind, NEW.title, NEW.revision, NEW.created_at, NEW.updated_at);
END;
--> statement-breakpoint
CREATE TRIGGER items_workspace_update AFTER UPDATE ON items
BEGIN
  DELETE FROM workspace_items WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id) AND id = OLD.id AND NEW.kind = 'mail-conversation';
  UPDATE workspace_items
  SET workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = NEW.account_id), id = NEW.id, kind = NEW.kind, title = NEW.title, revision = NEW.revision, created_at = NEW.created_at, updated_at = NEW.updated_at
  WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id) AND id = OLD.id AND NEW.kind <> 'mail-conversation';
  INSERT INTO workspace_items (workspace_id, id, kind, title, revision, created_at, updated_at)
  SELECT (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = NEW.account_id), NEW.id, NEW.kind, NEW.title, NEW.revision, NEW.created_at, NEW.updated_at
  WHERE OLD.kind = 'mail-conversation' AND NEW.kind <> 'mail-conversation';
END;
--> statement-breakpoint
CREATE TRIGGER items_workspace_delete AFTER DELETE ON items
BEGIN
  DELETE FROM workspace_items WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id) AND id = OLD.id;
END;
--> statement-breakpoint
CREATE TRIGGER tags_workspace_insert AFTER INSERT ON tags
BEGIN
  INSERT INTO workspace_tags (workspace_id, id, name, name_key)
  VALUES ((SELECT workspace_id FROM account_initial_workspaces WHERE account_id = NEW.account_id), NEW.id, NEW.name, NEW.name_key);
END;
--> statement-breakpoint
CREATE TRIGGER tags_workspace_update AFTER UPDATE ON tags
BEGIN
  UPDATE workspace_tags
  SET workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = NEW.account_id), id = NEW.id, name = NEW.name, name_key = NEW.name_key
  WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id) AND id = OLD.id;
END;
--> statement-breakpoint
CREATE TRIGGER tags_workspace_delete AFTER DELETE ON tags
BEGIN
  DELETE FROM workspace_tags WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id) AND id = OLD.id;
END;
--> statement-breakpoint
CREATE TRIGGER item_tags_workspace_insert AFTER INSERT ON item_tags
WHEN NOT EXISTS (SELECT 1 FROM items i WHERE i.account_id = NEW.account_id
    AND i.id = NEW.item_id AND i.kind = 'mail-conversation')
BEGIN
  INSERT INTO workspace_item_tags (workspace_id, item_id, tag_id)
  VALUES ((SELECT workspace_id FROM account_initial_workspaces WHERE account_id = NEW.account_id), NEW.item_id, NEW.tag_id);
END;
--> statement-breakpoint
CREATE TRIGGER item_tags_workspace_update AFTER UPDATE ON item_tags
BEGIN
  DELETE FROM workspace_item_tags WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id) AND item_id = OLD.item_id AND tag_id = OLD.tag_id;
  INSERT INTO workspace_item_tags (workspace_id, item_id, tag_id)
  SELECT (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = NEW.account_id), NEW.item_id, NEW.tag_id
  WHERE NOT EXISTS (SELECT 1 FROM items i WHERE i.account_id = NEW.account_id
    AND i.id = NEW.item_id AND i.kind = 'mail-conversation');
END;
--> statement-breakpoint
CREATE TRIGGER item_tags_workspace_delete AFTER DELETE ON item_tags
BEGIN
  DELETE FROM workspace_item_tags WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id) AND item_id = OLD.item_id AND tag_id = OLD.tag_id;
END;
--> statement-breakpoint
CREATE TRIGGER item_relations_workspace_insert AFTER INSERT ON item_relations
WHEN NOT EXISTS (SELECT 1 FROM items i WHERE i.account_id = NEW.account_id
    AND i.id IN (NEW.first_id, NEW.second_id) AND i.kind = 'mail-conversation')
BEGIN
  INSERT INTO workspace_item_relations (workspace_id, first_id, second_id)
  VALUES ((SELECT workspace_id FROM account_initial_workspaces WHERE account_id = NEW.account_id), NEW.first_id, NEW.second_id);
END;
--> statement-breakpoint
CREATE TRIGGER item_relations_workspace_update AFTER UPDATE ON item_relations
BEGIN
  DELETE FROM workspace_item_relations WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id) AND first_id = OLD.first_id AND second_id = OLD.second_id;
  INSERT INTO workspace_item_relations (workspace_id, first_id, second_id)
  SELECT (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = NEW.account_id), NEW.first_id, NEW.second_id
  WHERE NOT EXISTS (SELECT 1 FROM items i WHERE i.account_id = NEW.account_id
    AND i.id IN (NEW.first_id, NEW.second_id) AND i.kind = 'mail-conversation');
END;
--> statement-breakpoint
CREATE TRIGGER item_relations_workspace_delete AFTER DELETE ON item_relations
BEGIN
  DELETE FROM workspace_item_relations WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id) AND first_id = OLD.first_id AND second_id = OLD.second_id;
END;
--> statement-breakpoint
CREATE TRIGGER item_edges_workspace_insert AFTER INSERT ON item_edges
BEGIN
  INSERT INTO workspace_item_edges (workspace_id, kind, source_id, target_id)
  VALUES ((SELECT workspace_id FROM account_initial_workspaces WHERE account_id = NEW.account_id), NEW.kind, NEW.source_id, NEW.target_id);
END;
--> statement-breakpoint
CREATE TRIGGER item_edges_workspace_delete AFTER DELETE ON item_edges
BEGIN
  DELETE FROM workspace_item_edges WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id) AND kind = OLD.kind AND source_id = OLD.source_id AND target_id = OLD.target_id;
END;
--> statement-breakpoint
CREATE TRIGGER item_changes_workspace_insert AFTER INSERT ON item_changes
BEGIN
  INSERT INTO workspace_item_changes (workspace_id, resource, id, second_id, version)
  VALUES ((SELECT workspace_id FROM account_initial_workspaces WHERE account_id = NEW.account_id), NEW.resource, NEW.id, NEW.second_id, NEW.version);
END;
--> statement-breakpoint
CREATE TRIGGER item_changes_workspace_update AFTER UPDATE ON item_changes
WHEN EXISTS (SELECT 1 FROM workspace_item_changes WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id) AND resource = OLD.resource AND id = OLD.id AND second_id = OLD.second_id)
BEGIN
  UPDATE workspace_item_changes
  SET workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = NEW.account_id), resource = NEW.resource, id = NEW.id, second_id = NEW.second_id, version = NEW.version
  WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id) AND resource = OLD.resource AND id = OLD.id AND second_id = OLD.second_id;
END;
--> statement-breakpoint
CREATE TRIGGER item_changes_workspace_delete AFTER DELETE ON item_changes
BEGIN
  DELETE FROM workspace_item_changes WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id) AND resource = OLD.resource AND id = OLD.id AND second_id = OLD.second_id;
END;
--> statement-breakpoint
CREATE VIEW workspace_item_publications AS
SELECT workspace_id, resource, id, second_id FROM workspace_item_changes;
--> statement-breakpoint
CREATE TRIGGER workspace_item_publish
INSTEAD OF INSERT ON workspace_item_publications
WHEN NOT EXISTS (SELECT 1 FROM account_initial_workspaces WHERE workspace_id = NEW.workspace_id)
  AND EXISTS (SELECT 1 FROM teams WHERE id = NEW.workspace_id)
BEGIN
  INSERT INTO workspace_item_changes (workspace_id, resource, id, second_id, version)
  VALUES (NEW.workspace_id, NEW.resource, NEW.id, NEW.second_id,
    (SELECT coalesce(max(version), 0) + 1 FROM workspace_item_changes
     WHERE workspace_id = NEW.workspace_id))
  ON CONFLICT (workspace_id, resource, id, second_id) DO UPDATE SET version = excluded.version;
END;
--> statement-breakpoint
CREATE TRIGGER workspace_items_publish_insert AFTER INSERT ON workspace_items
WHEN NEW.kind IN ('task', 'file', 'project', 'tag', 'link', 'view')
BEGIN
  INSERT INTO workspace_item_publications VALUES (NEW.workspace_id, 'item', NEW.id, '');
END;
--> statement-breakpoint
CREATE TRIGGER workspace_items_publish_update AFTER UPDATE ON workspace_items
WHEN NEW.kind IN ('task', 'file', 'project', 'tag', 'link', 'view')
  AND (OLD.title IS NOT NEW.title OR OLD.revision IS NOT NEW.revision
    OR OLD.created_at IS NOT NEW.created_at OR OLD.updated_at IS NOT NEW.updated_at)
BEGIN
  INSERT INTO workspace_item_publications VALUES (NEW.workspace_id, 'item', NEW.id, '');
END;
--> statement-breakpoint
CREATE TRIGGER workspace_items_publish_delete AFTER DELETE ON workspace_items
WHEN OLD.kind IN ('task', 'file', 'project', 'tag', 'link', 'view')
BEGIN
  INSERT INTO workspace_item_publications VALUES (OLD.workspace_id, 'item', OLD.id, '');
END;
--> statement-breakpoint
CREATE TRIGGER workspace_item_tags_publish_insert AFTER INSERT ON workspace_item_tags
WHEN EXISTS (
  SELECT 1 FROM workspace_items WHERE workspace_id = NEW.workspace_id
    AND id = NEW.item_id AND kind IN ('task', 'file', 'project', 'tag', 'link', 'view')
)
BEGIN
  INSERT INTO workspace_item_publications VALUES (NEW.workspace_id, 'item', NEW.item_id, '');
END;
--> statement-breakpoint
CREATE TRIGGER workspace_item_relations_publish_insert AFTER INSERT ON workspace_item_relations
BEGIN
  INSERT INTO workspace_item_publications
  VALUES (NEW.workspace_id, 'related', NEW.first_id, NEW.second_id);
END;
--> statement-breakpoint
CREATE TRIGGER workspace_item_edges_publish_insert AFTER INSERT ON workspace_item_edges
BEGIN
  INSERT INTO workspace_item_publications
  VALUES (NEW.workspace_id, NEW.kind, NEW.source_id, NEW.target_id);
END;
--> statement-breakpoint
CREATE TRIGGER workspace_item_tags_publish_delete AFTER DELETE ON workspace_item_tags
WHEN EXISTS (
  SELECT 1 FROM workspace_items WHERE workspace_id = OLD.workspace_id
    AND id = OLD.item_id AND kind IN ('task', 'file', 'project', 'tag', 'link', 'view')
)
BEGIN
  INSERT INTO workspace_item_publications VALUES (OLD.workspace_id, 'item', OLD.item_id, '');
END;
--> statement-breakpoint
CREATE TRIGGER workspace_item_relations_publish_delete AFTER DELETE ON workspace_item_relations
BEGIN
  INSERT INTO workspace_item_publications
  VALUES (OLD.workspace_id, 'related', OLD.first_id, OLD.second_id);
END;
--> statement-breakpoint
CREATE TRIGGER workspace_item_edges_publish_delete AFTER DELETE ON workspace_item_edges
BEGIN
  INSERT INTO workspace_item_publications
  VALUES (OLD.workspace_id, OLD.kind, OLD.source_id, OLD.target_id);
END;
--> statement-breakpoint
-- Each edge is its own key. Changing one is an unlink followed by a link.
CREATE TRIGGER workspace_item_edges_immutable BEFORE UPDATE ON workspace_item_edges
BEGIN
  SELECT RAISE(ABORT, 'Replace an edge by deleting and inserting it');
END;
--> statement-breakpoint
CREATE TRIGGER workspace_item_edges_dependency BEFORE INSERT ON workspace_item_edges
WHEN NEW.kind = 'dependency'
BEGIN
  SELECT RAISE(ABORT, 'Dependencies require two tasks')
  WHERE NOT EXISTS (SELECT 1 FROM workspace_items WHERE workspace_id = NEW.workspace_id AND id = NEW.source_id AND kind = 'task')
     OR NOT EXISTS (SELECT 1 FROM workspace_items WHERE workspace_id = NEW.workspace_id AND id = NEW.target_id AND kind = 'task');

  -- Follow prerequisites starting at the target. UNION visits a shared
  -- prerequisite only once. Skip a cycle inside the write so competing
  -- requests cannot both succeed. The batch checks the resulting edge.
  SELECT RAISE(IGNORE) WHERE EXISTS (
    WITH RECURSIVE prerequisites(id) AS (
      SELECT target_id FROM workspace_item_edges
      WHERE workspace_id = NEW.workspace_id AND source_id = NEW.target_id AND kind = NEW.kind
      UNION
      SELECT e.target_id FROM prerequisites p JOIN workspace_item_edges e
        ON e.workspace_id = NEW.workspace_id AND e.source_id = p.id AND e.kind = NEW.kind
    )
    SELECT 1 FROM prerequisites WHERE id = NEW.source_id
  );
END;
--> statement-breakpoint
CREATE TRIGGER workspace_item_tags_immutable BEFORE UPDATE ON workspace_item_tags
WHEN NOT EXISTS (SELECT 1 FROM account_initial_workspaces WHERE workspace_id = OLD.workspace_id)
BEGIN
  SELECT RAISE(ABORT, 'Replace a membership or relation by deleting and inserting it');
END;
--> statement-breakpoint
CREATE TRIGGER workspace_item_relations_immutable BEFORE UPDATE ON workspace_item_relations
WHEN NOT EXISTS (SELECT 1 FROM account_initial_workspaces WHERE workspace_id = OLD.workspace_id)
BEGIN
  SELECT RAISE(ABORT, 'Replace a membership or relation by deleting and inserting it');
END;
--> statement-breakpoint
CREATE TRIGGER workspace_items_identity BEFORE UPDATE OF workspace_id, id, kind ON workspace_items
WHEN (OLD.workspace_id IS NOT NEW.workspace_id OR OLD.id IS NOT NEW.id OR OLD.kind IS NOT NEW.kind)
  AND NOT EXISTS (SELECT 1 FROM account_initial_workspaces WHERE workspace_id = OLD.workspace_id)
BEGIN
  SELECT RAISE(ABORT, 'Workspace item identity is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER workspace_tags_identity BEFORE UPDATE OF workspace_id, id ON workspace_tags
WHEN (OLD.workspace_id IS NOT NEW.workspace_id OR OLD.id IS NOT NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'Workspace tag identity is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER workspace_tags_item_insert AFTER INSERT ON workspace_tags
WHEN NOT EXISTS (SELECT 1 FROM account_initial_workspaces WHERE workspace_id = NEW.workspace_id)
  AND length(CAST(NEW.id AS BLOB)) = 36
  AND NEW.id GLOB '????????-????-4???-[89aAbB]???-????????????'
  AND length(replace(NEW.id, '-', '')) = 32
  AND replace(NEW.id, '-', '') NOT GLOB '*[^0-9a-fA-F]*'
BEGIN
  SELECT RAISE(ABORT, 'Tag item ID is in use')
  WHERE EXISTS (SELECT 1 FROM workspace_items WHERE workspace_id = NEW.workspace_id AND id = NEW.id);
  INSERT INTO workspace_items (workspace_id, id, kind, title, revision, created_at, updated_at)
  VALUES (NEW.workspace_id, NEW.id, 'tag', NEW.name,
    lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) ||
      '-' || substr('89ab', (random() & 3) + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
    CAST(unixepoch('subsec') * 1000 AS INTEGER), CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
--> statement-breakpoint
CREATE TRIGGER workspace_tags_item_update AFTER UPDATE OF name ON workspace_tags
WHEN NOT EXISTS (SELECT 1 FROM account_initial_workspaces WHERE workspace_id = NEW.workspace_id)
  AND OLD.name IS NOT NEW.name
  AND length(CAST(NEW.id AS BLOB)) = 36
  AND NEW.id GLOB '????????-????-4???-[89aAbB]???-????????????'
  AND length(replace(NEW.id, '-', '')) = 32
  AND replace(NEW.id, '-', '') NOT GLOB '*[^0-9a-fA-F]*'
BEGIN
  UPDATE workspace_items SET title = NEW.name,
    revision = lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) ||
      '-' || substr('89ab', (random() & 3) + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
    updated_at = max(updated_at + 1, CAST(unixepoch('subsec') * 1000 AS INTEGER))
  WHERE workspace_id = NEW.workspace_id AND id = NEW.id AND kind = 'tag';
END;
--> statement-breakpoint
CREATE TRIGGER workspace_tags_item_delete AFTER DELETE ON workspace_tags
WHEN NOT EXISTS (SELECT 1 FROM account_initial_workspaces WHERE workspace_id = OLD.workspace_id)
  AND length(CAST(OLD.id AS BLOB)) = 36
  AND OLD.id GLOB '????????-????-4???-[89aAbB]???-????????????'
  AND length(replace(OLD.id, '-', '')) = 32
  AND replace(OLD.id, '-', '') NOT GLOB '*[^0-9a-fA-F]*'
BEGIN
  DELETE FROM workspace_items WHERE workspace_id = OLD.workspace_id AND id = OLD.id AND kind = 'tag';
END;
