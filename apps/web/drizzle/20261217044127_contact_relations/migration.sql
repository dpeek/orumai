ALTER TABLE `contact_deletions` ADD `item_relations` text;
--> statement-breakpoint
CREATE TRIGGER remember_contact_item_relations AFTER INSERT ON contact_deletions
BEGIN
  -- Capture the canonical pairs before deleting the item cascades to its links.
  UPDATE contact_deletions SET item_relations = (
    SELECT json_object('workspaceId', w.workspace_id, 'neighbours', json((
      SELECT json_group_array(json_object('id', neighbour.id, 'kind', neighbour.kind, 'createdAt', neighbour.created_at))
      FROM (
        SELECT second_id AS id FROM item_relations WHERE account_id = w.account_id AND first_id = NEW.id
        UNION ALL
        SELECT first_id AS id FROM item_relations WHERE account_id = w.account_id AND second_id = NEW.id
      ) pair JOIN items neighbour ON neighbour.account_id = w.account_id AND neighbour.id = pair.id
    )))
    FROM private_contact_workspaces w JOIN items i ON i.account_id = w.account_id AND i.id = NEW.id
    WHERE w.account_id = NEW.directory_owner_id AND i.kind = 'contact' AND i.revision = NEW.revision
  ) WHERE id = NEW.id;
END;
--> statement-breakpoint
DROP TRIGGER restore_directory_contact_item;
--> statement-breakpoint
CREATE TRIGGER restore_directory_contact_item AFTER DELETE ON contact_deletions
WHEN OLD.expires_at > 0 AND EXISTS (
  SELECT 1 FROM people p WHERE p.id = OLD.id AND p.directory_owner_id = OLD.directory_owner_id
    AND p.account_id IS NULL AND p.revision <> OLD.revision
)
BEGIN
  INSERT INTO contact_item_publications
  VALUES (OLD.directory_owner_id, OLD.id, coalesce(OLD.item_created_at, 0), unixepoch('subsec') * 1000);

  -- Only Undo has a live restored contact. Use its original private workspace
  -- and restore links to neighbours that are still visible there.
  INSERT INTO item_relations (account_id, first_id, second_id)
  SELECT c.account_id, min(c.id, i.id), max(c.id, i.id)
  FROM workspace_contact_sources c
  JOIN json_each(OLD.item_relations, '$.neighbours') n
  JOIN workspace_items i ON i.workspace_id = c.workspace_id
    AND i.id = json_extract(n.value, '$.id') AND i.kind = json_extract(n.value, '$.kind')
    AND i.created_at = json_extract(n.value, '$.createdAt')
  JOIN items a ON a.account_id = c.account_id AND a.id = i.id
  WHERE c.account_id = OLD.directory_owner_id AND c.id = OLD.id
    AND c.workspace_id = json_extract(OLD.item_relations, '$.workspaceId')
    AND i.id <> c.id AND a.kind = i.kind
    AND (
      i.kind IN ('task', 'file', 'project', 'tag')
      OR (i.kind = 'contact' AND EXISTS (
        SELECT 1 FROM workspace_contact_sources s WHERE s.workspace_id = i.workspace_id
          AND s.id = i.id AND s.revision = i.revision AND s.title = i.title
      ))
      OR (i.kind = 'link' AND EXISTS (
        SELECT 1 FROM workspace_links l WHERE l.workspace_id = i.workspace_id AND l.id = i.id
      ))
      OR (i.kind = 'view' AND EXISTS (
        SELECT 1 FROM saved_views v WHERE v.account_id = c.account_id
          AND v.item_id = i.id AND v.deleted_receipt IS NULL
      ))
    )
  ON CONFLICT DO NOTHING;
END;
--> statement-breakpoint
-- A foreign grant or roster entry hides the private projection. Invalidate
-- the existing owner's cursor so cached summaries and links are discarded.
CREATE TRIGGER invalidate_contact_access_on_reader_insert AFTER INSERT ON workspace_item_readers
BEGIN
  UPDATE workspace_item_readers SET revision = lower(hex(randomblob(16)))
  WHERE workspace_id = NEW.workspace_id AND account_id = (
    SELECT account_id FROM account_initial_workspaces WHERE workspace_id = NEW.workspace_id
      AND account_id <> NEW.account_id
  );
END;
--> statement-breakpoint
CREATE TRIGGER invalidate_contact_access_on_reader_move AFTER UPDATE OF workspace_id, account_id ON workspace_item_readers
WHEN OLD.workspace_id IS NOT NEW.workspace_id OR OLD.account_id IS NOT NEW.account_id
BEGIN
  UPDATE workspace_item_readers SET revision = lower(hex(randomblob(16)))
  WHERE workspace_id = NEW.workspace_id AND account_id = (
    SELECT account_id FROM account_initial_workspaces WHERE workspace_id = NEW.workspace_id
      AND account_id <> NEW.account_id
  );
END;
--> statement-breakpoint
CREATE TRIGGER invalidate_contact_access_on_membership_insert AFTER INSERT ON team_memberships
BEGIN
  UPDATE workspace_item_readers SET revision = lower(hex(randomblob(16)))
  WHERE (workspace_id, account_id) IN (
    SELECT workspace_id, account_id FROM account_initial_workspaces WHERE workspace_id = NEW.team_id
  );
END;
--> statement-breakpoint
CREATE TRIGGER invalidate_contact_access_on_membership_move AFTER UPDATE OF team_id ON team_memberships
WHEN OLD.team_id IS NOT NEW.team_id
BEGIN
  UPDATE workspace_item_readers SET revision = lower(hex(randomblob(16)))
  WHERE (workspace_id, account_id) IN (
    SELECT workspace_id, account_id FROM account_initial_workspaces WHERE workspace_id = NEW.team_id
  );
END;
