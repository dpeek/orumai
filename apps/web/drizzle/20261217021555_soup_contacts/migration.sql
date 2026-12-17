ALTER TABLE `contact_deletions` ADD `item_created_at` integer;
--> statement-breakpoint
DROP TRIGGER items_change_insert;
--> statement-breakpoint
CREATE TRIGGER items_change_insert AFTER INSERT ON items
WHEN NEW.kind IN ('task', 'file', 'project', 'tag', 'link', 'contact')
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
WHEN NEW.kind IN ('task', 'file', 'project', 'tag', 'link', 'contact') AND (OLD.title IS NOT NEW.title OR OLD.updated_at IS NOT NEW.updated_at)
BEGIN
  UPDATE item_changes
  SET version = (SELECT max(version) + 1 FROM item_changes WHERE account_id = NEW.account_id)
  WHERE account_id = NEW.account_id AND resource = 'item' AND id = NEW.id;
END;
--> statement-breakpoint
DROP TRIGGER task_item_revision_change;
--> statement-breakpoint
CREATE TRIGGER task_item_revision_change AFTER UPDATE OF revision, created_at ON items
WHEN NEW.kind IN ('task', 'project', 'contact')
  AND OLD.title IS NEW.title AND OLD.updated_at IS NEW.updated_at
  AND (OLD.revision IS NOT NEW.revision OR OLD.created_at IS NOT NEW.created_at)
BEGIN
  UPDATE item_changes
  SET version = (SELECT max(version) + 1 FROM item_changes WHERE account_id = NEW.account_id)
  WHERE account_id = NEW.account_id AND resource = 'item' AND id = NEW.id AND second_id = '';
END;
--> statement-breakpoint
DROP TRIGGER items_change_delete;
--> statement-breakpoint
CREATE TRIGGER items_change_delete AFTER DELETE ON items
WHEN OLD.kind IN ('task', 'file', 'project', 'tag', 'link', 'contact') AND EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id)
BEGIN
  UPDATE item_changes
  SET version = (SELECT max(version) + 1 FROM item_changes WHERE account_id = OLD.account_id)
  WHERE account_id = OLD.account_id AND resource = 'item' AND id = OLD.id;
END;
--> statement-breakpoint
DROP TRIGGER item_relations_change_insert;
--> statement-breakpoint
CREATE TRIGGER item_relations_change_insert AFTER INSERT ON item_relations
WHEN EXISTS (SELECT 1 FROM items WHERE account_id = NEW.account_id AND id = NEW.first_id AND kind IN ('task', 'file', 'view', 'project', 'tag', 'link', 'contact'))
  AND EXISTS (SELECT 1 FROM items WHERE account_id = NEW.account_id AND id = NEW.second_id AND kind IN ('task', 'file', 'view', 'project', 'tag', 'link', 'contact'))
BEGIN
  INSERT INTO item_changes (account_id, resource, id, second_id, version)
  VALUES (NEW.account_id, 'related', NEW.first_id, NEW.second_id,
    (SELECT coalesce(max(version), 0) + 1 FROM item_changes WHERE account_id = NEW.account_id))
  ON CONFLICT (account_id, resource, id, second_id) DO UPDATE SET version = excluded.version;
END;
--> statement-breakpoint
DROP TRIGGER workspace_items_publish_insert;
--> statement-breakpoint
CREATE TRIGGER workspace_items_publish_insert AFTER INSERT ON workspace_items
WHEN NEW.kind IN ('task', 'file', 'project', 'tag', 'link', 'view', 'contact')
BEGIN
  INSERT INTO workspace_item_publications VALUES (NEW.workspace_id, 'item', NEW.id, '');
END;
--> statement-breakpoint
DROP TRIGGER workspace_items_publish_update;
--> statement-breakpoint
CREATE TRIGGER workspace_items_publish_update AFTER UPDATE ON workspace_items
WHEN NEW.kind IN ('task', 'file', 'project', 'tag', 'link', 'view', 'contact')
  AND (OLD.title IS NOT NEW.title OR OLD.revision IS NOT NEW.revision
    OR OLD.created_at IS NOT NEW.created_at OR OLD.updated_at IS NOT NEW.updated_at)
BEGIN
  INSERT INTO workspace_item_publications VALUES (NEW.workspace_id, 'item', NEW.id, '');
END;
--> statement-breakpoint
DROP TRIGGER workspace_items_publish_delete;
--> statement-breakpoint
CREATE TRIGGER workspace_items_publish_delete AFTER DELETE ON workspace_items
WHEN OLD.kind IN ('task', 'file', 'project', 'tag', 'link', 'view', 'contact')
BEGIN
  INSERT INTO workspace_item_publications VALUES (OLD.workspace_id, 'item', OLD.id, '');
END;
--> statement-breakpoint
DROP TRIGGER workspace_item_tags_publish_insert;
--> statement-breakpoint
CREATE TRIGGER workspace_item_tags_publish_insert AFTER INSERT ON workspace_item_tags
WHEN EXISTS (
  SELECT 1 FROM workspace_items WHERE workspace_id = NEW.workspace_id
    AND id = NEW.item_id AND kind IN ('task', 'file', 'project', 'tag', 'link', 'view', 'contact')
)
BEGIN
  INSERT INTO workspace_item_publications VALUES (NEW.workspace_id, 'item', NEW.item_id, '');
END;
--> statement-breakpoint
DROP TRIGGER workspace_item_tags_publish_delete;
--> statement-breakpoint
CREATE TRIGGER workspace_item_tags_publish_delete AFTER DELETE ON workspace_item_tags
WHEN EXISTS (
  SELECT 1 FROM workspace_items WHERE workspace_id = OLD.workspace_id
    AND id = OLD.item_id AND kind IN ('task', 'file', 'project', 'tag', 'link', 'view', 'contact')
)
BEGIN
  INSERT INTO workspace_item_publications VALUES (OLD.workspace_id, 'item', OLD.item_id, '');
END;
--> statement-breakpoint
-- An initial mapping alone is not proof of a private directory destination.
CREATE VIEW private_contact_workspaces AS
SELECT m.account_id, m.workspace_id
FROM account_initial_workspaces m
JOIN teams t ON t.id = m.workspace_id AND t.owner_id = m.account_id
WHERE length(CAST(t.id AS BLOB)) = 36
  AND t.id GLOB '????????-????-4???-[89aAbB]???-????????????'
  AND length(replace(t.id, '-', '')) = 32
  AND replace(t.id, '-', '') NOT GLOB '*[^0-9a-fA-F]*'
  AND NOT EXISTS (SELECT 1 FROM team_memberships r WHERE r.team_id = t.id)
  AND EXISTS (
    SELECT 1 FROM workspace_item_readers r WHERE r.workspace_id = t.id AND r.account_id = m.account_id
  )
  AND NOT EXISTS (
    SELECT 1 FROM workspace_item_readers r WHERE r.workspace_id = t.id AND r.account_id <> m.account_id
  );
--> statement-breakpoint
-- Match ItemId and PersonId together so every published ID opens in Contacts.
CREATE VIEW contact_directory_ids AS
SELECT directory_owner_id AS account_id, id, 0 AS pending
FROM people WHERE directory_owner_id IS NOT NULL AND account_id IS NULL
  AND kind IN ('person', 'company')
UNION ALL
SELECT directory_owner_id, id, 1 FROM contact_deletions;
--> statement-breakpoint
CREATE VIEW contact_directory_uuids AS
SELECT * FROM contact_directory_ids
WHERE length(CAST(id AS BLOB)) = 36
  AND id GLOB '????????-????-4???-[89ab]???-????????????'
  AND length(replace(id, '-', '')) = 32
  AND replace(id, '-', '') NOT GLOB '*[^0-9a-f]*';
--> statement-breakpoint
CREATE VIEW workspace_contact_sources AS
SELECT w.workspace_id, w.account_id, p.id, p.revision,
  coalesce(nullif(p.name, ''), nullif(CASE p.kind
    WHEN 'person' THEN (
      SELECT email FROM person_addresses
      WHERE person_id = p.id AND owner_account_id = w.account_id ORDER BY email LIMIT 1
    )
    WHEN 'company' THEN (
      SELECT domain FROM company_domains WHERE company_id = p.id ORDER BY position LIMIT 1
    )
  END, ''), 'Unnamed contact') AS title
FROM contact_directory_uuids c
JOIN people p ON p.id = c.id
JOIN private_contact_workspaces w ON w.account_id = c.account_id
WHERE c.pending = 0 AND NOT EXISTS (SELECT 1 FROM contact_deletions d WHERE d.id = p.id);
--> statement-breakpoint
-- The account tables own publication in the initial workspace. Their
-- existing triggers mirror each item and change key into workspace Soup.
CREATE VIEW contact_item_publications AS
SELECT account_id, id, created_at, updated_at FROM items WHERE kind = 'contact';
--> statement-breakpoint
CREATE TRIGGER publish_contact_item
INSTEAD OF INSERT ON contact_item_publications
BEGIN
  INSERT INTO items (account_id, id, kind, title, revision, created_at, updated_at)
  SELECT account_id, id, 'contact', title, revision, NEW.created_at, NEW.updated_at
  FROM workspace_contact_sources WHERE account_id = NEW.account_id AND id = NEW.id
  ON CONFLICT (account_id, id) DO UPDATE SET
    title = excluded.title, revision = excluded.revision,
    updated_at = max(items.updated_at, excluded.updated_at)
  WHERE items.kind = 'contact'
    AND (items.title IS NOT excluded.title OR items.revision IS NOT excluded.revision);
END;
--> statement-breakpoint
CREATE TRIGGER reserve_contact_item_id BEFORE INSERT ON items
WHEN NEW.kind = 'contact'
BEGIN
  SELECT RAISE(ABORT, 'Contact item requires a private directory source')
  WHERE NOT EXISTS (
    SELECT 1 FROM workspace_contact_sources
    WHERE account_id = NEW.account_id AND id = NEW.id
      AND title = NEW.title AND revision = NEW.revision
  );
  SELECT RAISE(ABORT, 'Contact item ID is in use')
  WHERE EXISTS (
    SELECT 1 FROM items WHERE account_id = NEW.account_id AND id = NEW.id AND kind <> 'contact'
  ) OR EXISTS (
    SELECT 1 FROM workspace_items i JOIN account_initial_workspaces m USING (workspace_id)
    WHERE m.account_id = NEW.account_id AND i.id = NEW.id
      AND (i.kind <> 'contact' OR NOT EXISTS (
        SELECT 1 FROM items WHERE account_id = NEW.account_id AND id = NEW.id AND kind = 'contact'
      ))
  ) OR EXISTS (
    SELECT 1 FROM item_changes WHERE account_id = NEW.account_id AND id = NEW.id
      AND ((resource = 'kind' AND second_id <> 'contact')
        OR (resource = 'item' AND second_id = '' AND NOT EXISTS (
          SELECT 1 FROM item_changes WHERE account_id = NEW.account_id AND id = NEW.id
            AND resource = 'kind' AND second_id = 'contact'
        )))
  ) OR EXISTS (
    SELECT 1 FROM workspace_item_changes c JOIN account_initial_workspaces m USING (workspace_id)
    WHERE m.account_id = NEW.account_id AND c.id = NEW.id
      AND ((c.resource = 'kind' AND c.second_id <> 'contact')
        OR (c.resource IN ('item', 'kind') AND NOT EXISTS (
          SELECT 1 FROM item_changes a WHERE a.account_id = NEW.account_id AND a.id = NEW.id
            AND a.resource = c.resource AND a.second_id = c.second_id AND a.version = c.version
        )))
  );

  INSERT INTO item_changes (account_id, resource, id, second_id, version)
  SELECT NEW.account_id, 'kind', NEW.id, 'contact',
    (SELECT coalesce(max(version), 0) + 1 FROM item_changes WHERE account_id = NEW.account_id)
  WHERE NOT EXISTS (
    SELECT 1 FROM item_changes WHERE account_id = NEW.account_id AND resource = 'kind'
      AND id = NEW.id AND second_id = 'contact'
  );
END;
--> statement-breakpoint
CREATE TRIGGER protect_contact_item_id BEFORE INSERT ON items
WHEN NEW.kind <> 'contact' AND EXISTS (
  SELECT 1 FROM item_changes WHERE account_id = NEW.account_id
    AND resource = 'kind' AND id = NEW.id AND second_id = 'contact'
)
BEGIN
  SELECT RAISE(ABORT, 'Item ID is reserved for a contact');
END;
--> statement-breakpoint
CREATE TRIGGER protect_workspace_contact_item_insert BEFORE INSERT ON workspace_items
WHEN (NEW.kind = 'contact' AND NOT EXISTS (
    SELECT 1 FROM workspace_contact_sources s JOIN items i ON i.account_id = s.account_id AND i.id = s.id
    WHERE s.workspace_id = NEW.workspace_id AND s.id = NEW.id AND i.kind = 'contact'
      AND i.title = NEW.title AND i.revision = NEW.revision
  )) OR (NEW.kind <> 'contact' AND EXISTS (
    SELECT 1 FROM workspace_item_changes WHERE workspace_id = NEW.workspace_id
      AND resource = 'kind' AND id = NEW.id AND second_id = 'contact'
  ))
BEGIN
  SELECT RAISE(ABORT, 'Invalid workspace contact item');
END;
--> statement-breakpoint
CREATE TRIGGER keep_contact_item_identity BEFORE UPDATE OF account_id, id, kind ON items
WHEN (OLD.account_id IS NOT NEW.account_id OR OLD.id IS NOT NEW.id OR OLD.kind IS NOT NEW.kind)
  AND (OLD.kind = 'contact' OR NEW.kind = 'contact' OR EXISTS (
    SELECT 1 FROM item_changes WHERE account_id = NEW.account_id
      AND resource = 'kind' AND id = NEW.id AND second_id = 'contact'
  ))
BEGIN
  SELECT RAISE(ABORT, 'Contact item identity is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER keep_workspace_contact_item_identity BEFORE UPDATE OF workspace_id, id, kind ON workspace_items
WHEN (OLD.workspace_id IS NOT NEW.workspace_id OR OLD.id IS NOT NEW.id OR OLD.kind IS NOT NEW.kind)
  AND (OLD.kind = 'contact' OR NEW.kind = 'contact' OR EXISTS (
    SELECT 1 FROM workspace_item_changes WHERE workspace_id = NEW.workspace_id
      AND resource = 'kind' AND id = NEW.id AND second_id = 'contact'
  ))
BEGIN
  SELECT RAISE(ABORT, 'Contact item identity is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER keep_directory_contact_identity BEFORE UPDATE OF id, directory_owner_id, account_id ON people
WHEN OLD.directory_owner_id IS NOT NULL AND OLD.account_id IS NULL
  AND (NEW.id IS NOT OLD.id OR NEW.directory_owner_id IS NOT OLD.directory_owner_id OR NEW.account_id IS NOT OLD.account_id)
BEGIN
  SELECT RAISE(ABORT, 'Directory contact identity is immutable');
END;
--> statement-breakpoint
CREATE TRIGGER directory_contact_item_insert AFTER INSERT ON people
WHEN NEW.directory_owner_id IS NOT NULL AND NEW.account_id IS NULL
BEGIN
  SELECT RAISE(ABORT, 'Contact item ID is reserved for Undo')
  WHERE EXISTS (
    SELECT 1 FROM item_changes WHERE account_id = NEW.directory_owner_id
      AND resource = 'kind' AND id = NEW.id AND second_id = 'contact'
  ) AND NOT EXISTS (
    SELECT 1 FROM contact_deletions WHERE directory_owner_id = NEW.directory_owner_id AND id = NEW.id
  );
  INSERT INTO contact_item_publications
  VALUES (NEW.directory_owner_id, NEW.id, unixepoch('subsec') * 1000, unixepoch('subsec') * 1000);
END;
--> statement-breakpoint
CREATE TRIGGER directory_contact_item_update AFTER UPDATE OF revision, name, kind ON people
WHEN NEW.directory_owner_id IS NOT NULL AND NEW.account_id IS NULL
BEGIN
  INSERT INTO contact_item_publications
  VALUES (NEW.directory_owner_id, NEW.id, 0, unixepoch('subsec') * 1000);
END;
--> statement-breakpoint
CREATE TRIGGER directory_contact_item_delete AFTER DELETE ON people
WHEN OLD.directory_owner_id IS NOT NULL AND OLD.account_id IS NULL
BEGIN
  DELETE FROM items WHERE account_id = OLD.directory_owner_id AND id = OLD.id AND kind = 'contact';
END;
--> statement-breakpoint
-- Older writers save the parent before replacing its children. Repair
-- fallback titles as the child rows arrive, in that same write transaction.
CREATE TRIGGER contact_address_item_insert AFTER INSERT ON person_addresses
BEGIN
  INSERT INTO contact_item_publications
  SELECT NEW.owner_account_id, NEW.person_id, 0, unixepoch('subsec') * 1000
  FROM people WHERE id = NEW.person_id AND name = '' AND kind = 'person';
END;
--> statement-breakpoint
CREATE TRIGGER contact_address_item_delete AFTER DELETE ON person_addresses
BEGIN
  INSERT INTO contact_item_publications
  SELECT OLD.owner_account_id, OLD.person_id, 0, unixepoch('subsec') * 1000
  FROM people WHERE id = OLD.person_id AND name = '' AND kind = 'person';
END;
--> statement-breakpoint
CREATE TRIGGER contact_domain_item_insert AFTER INSERT ON company_domains
BEGIN
  INSERT INTO contact_item_publications
  SELECT directory_owner_id, id, 0, unixepoch('subsec') * 1000
  FROM people WHERE id = NEW.company_id AND name = '' AND kind = 'company';
END;
--> statement-breakpoint
CREATE TRIGGER contact_domain_item_delete AFTER DELETE ON company_domains
BEGIN
  INSERT INTO contact_item_publications
  SELECT directory_owner_id, id, 0, unixepoch('subsec') * 1000
  FROM people WHERE id = OLD.company_id AND name = '' AND kind = 'company';
END;
--> statement-breakpoint
CREATE TRIGGER remember_contact_item_creation AFTER INSERT ON contact_deletions
BEGIN
  UPDATE contact_deletions SET item_created_at = (
    SELECT created_at FROM items WHERE account_id = NEW.directory_owner_id AND id = NEW.id AND kind = 'contact'
  ) WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER restore_directory_contact_item AFTER DELETE ON contact_deletions
BEGIN
  -- Expiry also removes receipts, but has no live directory row to publish.
  INSERT INTO contact_item_publications
  VALUES (OLD.directory_owner_id, OLD.id, coalesce(OLD.item_created_at, 0), unixepoch('subsec') * 1000);
END;
--> statement-breakpoint
-- Detect occupied keys even for pending Undo or if a destination cannot be
-- proven private. A matching ID in an unrelated workspace is harmless.
CREATE VIEW contact_backfill_check AS SELECT 1 AS collision;
--> statement-breakpoint
CREATE TRIGGER abort_contact_backfill INSTEAD OF INSERT ON contact_backfill_check
BEGIN
  SELECT RAISE(ABORT, 'Contact backfill found an occupied item ID');
END;
--> statement-breakpoint
INSERT INTO contact_backfill_check
SELECT 1 FROM contact_directory_uuids c
LEFT JOIN account_initial_workspaces w ON w.account_id = c.account_id
WHERE (c.pending = 1 AND EXISTS (SELECT 1 FROM people WHERE id = c.id))
  OR EXISTS (SELECT 1 FROM items WHERE account_id = c.account_id AND id = c.id)
  OR EXISTS (SELECT 1 FROM item_changes WHERE account_id = c.account_id AND id = c.id AND resource IN ('item', 'kind'))
  OR EXISTS (SELECT 1 FROM workspace_items WHERE workspace_id = w.workspace_id AND id = c.id)
  OR EXISTS (SELECT 1 FROM workspace_item_changes WHERE workspace_id = w.workspace_id AND id = c.id AND resource IN ('item', 'kind'))
LIMIT 1;
--> statement-breakpoint
DROP VIEW contact_backfill_check;
--> statement-breakpoint
-- The directory has no historical dates. Use Soup's unknown date of zero.
INSERT INTO contact_item_publications
SELECT account_id, id, 0, 0 FROM workspace_contact_sources ORDER BY account_id, id;
--> statement-breakpoint
-- A directory can keep accepting edits while its workspace lacks proof.
-- Repair its projection when a grant or roster change restores that proof.
CREATE TRIGGER refresh_private_contact_workspace
INSTEAD OF INSERT ON private_contact_workspaces
WHEN EXISTS (SELECT 1 FROM private_contact_workspaces WHERE workspace_id = NEW.workspace_id)
BEGIN
  INSERT INTO contact_item_publications
  SELECT account_id, id, 0, unixepoch('subsec') * 1000
  FROM workspace_contact_sources WHERE workspace_id = NEW.workspace_id;

  -- Readers may have advanced past the keys while the projection was hidden.
  INSERT INTO item_changes (account_id, resource, id, second_id, version)
  SELECT m.account_id, c.resource, c.id, c.second_id,
    (SELECT max(version) FROM item_changes WHERE account_id = m.account_id)
      + row_number() OVER (ORDER BY c.version)
  FROM private_contact_workspaces m JOIN item_changes c USING (account_id)
  WHERE m.workspace_id = NEW.workspace_id
    AND c.resource IN ('item', 'related') AND EXISTS (
      SELECT 1 FROM item_changes k WHERE k.account_id = c.account_id
        AND k.resource = 'kind' AND k.second_id = 'contact' AND k.id IN (c.id, c.second_id)
    )
  ON CONFLICT (account_id, resource, id, second_id) DO UPDATE SET version = excluded.version;
END;
--> statement-breakpoint
CREATE TRIGGER refresh_contacts_on_reader_insert AFTER INSERT ON workspace_item_readers
BEGIN
  INSERT INTO private_contact_workspaces (workspace_id) VALUES (NEW.workspace_id);
END;
--> statement-breakpoint
CREATE TRIGGER refresh_contacts_on_reader_delete AFTER DELETE ON workspace_item_readers
BEGIN
  INSERT INTO private_contact_workspaces (workspace_id) VALUES (OLD.workspace_id);
END;
--> statement-breakpoint
CREATE TRIGGER refresh_contacts_on_reader_move AFTER UPDATE OF workspace_id, account_id ON workspace_item_readers
WHEN OLD.workspace_id IS NOT NEW.workspace_id OR OLD.account_id IS NOT NEW.account_id
BEGIN
  INSERT INTO private_contact_workspaces (workspace_id)
  SELECT workspace_id FROM private_contact_workspaces WHERE workspace_id IN (OLD.workspace_id, NEW.workspace_id);
END;
--> statement-breakpoint
CREATE TRIGGER refresh_contacts_on_membership_delete AFTER DELETE ON team_memberships
BEGIN
  INSERT INTO private_contact_workspaces (workspace_id) VALUES (OLD.team_id);
END;
--> statement-breakpoint
CREATE TRIGGER refresh_contacts_on_membership_move AFTER UPDATE OF team_id ON team_memberships
WHEN OLD.team_id IS NOT NEW.team_id
BEGIN
  INSERT INTO private_contact_workspaces (workspace_id) VALUES (OLD.team_id);
END;
