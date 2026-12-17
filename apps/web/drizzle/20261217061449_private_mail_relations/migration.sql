CREATE TABLE `deleted_contact_mail_relations` (
	`account_id` text NOT NULL,
	`conversation_item_id` text NOT NULL,
	`contact_id` text NOT NULL,
	CONSTRAINT `deleted_contact_mail_relations_pk` PRIMARY KEY(`account_id`, `conversation_item_id`, `contact_id`),
	CONSTRAINT `fk_deleted_contact_mail_relations_account_id_conversation_item_id_mail_conversations_account_id_item_id_fk` FOREIGN KEY (`account_id`,`conversation_item_id`) REFERENCES `mail_conversations`(`account_id`,`item_id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `deleted_contact_mail_relations_by_contact` ON `deleted_contact_mail_relations` (`contact_id`,`account_id`);
--> statement-breakpoint
-- Move any Mail neighbours captured by the previous contact Undo trigger.
INSERT INTO deleted_contact_mail_relations (account_id, conversation_item_id, contact_id)
SELECT w.account_id, c.item_id, d.id
FROM contact_deletions d JOIN account_initial_workspaces w ON w.account_id = d.directory_owner_id
  AND w.workspace_id = json_extract(d.item_relations, '$.workspaceId')
JOIN json_each(d.item_relations, '$.neighbours') n
JOIN mail_conversations c ON c.account_id = w.account_id AND c.item_id = json_extract(n.value, '$.id')
JOIN items i ON i.account_id = c.account_id AND i.id = c.item_id AND i.kind = 'mail-conversation'
WHERE json_extract(n.value, '$.kind') = 'mail-conversation'
  AND EXISTS (SELECT 1 FROM mail_index_messages m WHERE m.mailbox_id = c.mailbox_id
    AND m.thread_id = c.thread_id AND (m.deleted = 0 OR m.deleted_at IS NOT NULL))
ON CONFLICT DO NOTHING;
--> statement-breakpoint
UPDATE contact_deletions AS d SET item_relations = json_set(d.item_relations, '$.neighbours', json((
  SELECT json_group_array(json(n.value)) FROM json_each(d.item_relations, '$.neighbours') n
  WHERE json_extract(n.value, '$.kind') <> 'mail-conversation'
))) WHERE EXISTS (
  SELECT 1 FROM json_each(d.item_relations, '$.neighbours') n
  WHERE json_extract(n.value, '$.kind') = 'mail-conversation'
);
--> statement-breakpoint
-- The old Worker moves message memberships before its tag-only merge deletes
-- losing items. Move the links on the last retained membership update so both
-- Worker versions do this in the index batch, before either endpoint cascades.
CREATE TRIGGER move_mail_conversation_relations
AFTER UPDATE OF thread_id ON mail_index_messages
WHEN OLD.thread_id <> NEW.thread_id AND (OLD.deleted = 0 OR OLD.deleted_at IS NOT NULL)
  AND NOT EXISTS (
    SELECT 1 FROM mail_index_messages m WHERE m.mailbox_id = OLD.mailbox_id
      AND m.thread_id = OLD.thread_id AND (m.deleted = 0 OR m.deleted_at IS NOT NULL)
  )
BEGIN
  INSERT INTO item_relations (account_id, first_id, second_id)
  SELECT loser.account_id, min(survivor.item_id, neighbour.id), max(survivor.item_id, neighbour.id)
  FROM mail_conversations loser
  JOIN mail_conversations survivor ON survivor.mailbox_id = loser.mailbox_id
    AND survivor.account_id = loser.account_id AND survivor.thread_id = NEW.thread_id
  JOIN item_relations r ON r.account_id = loser.account_id
    AND loser.item_id IN (r.first_id, r.second_id)
  JOIN items neighbour ON neighbour.account_id = loser.account_id
    AND neighbour.id = CASE WHEN r.first_id = loser.item_id THEN r.second_id ELSE r.first_id END
  WHERE loser.mailbox_id = OLD.mailbox_id AND loser.thread_id = OLD.thread_id
    AND neighbour.kind IN ('task', 'file', 'project', 'tag', 'link', 'view', 'contact')
  ON CONFLICT DO NOTHING;

  INSERT INTO deleted_contact_mail_relations (account_id, conversation_item_id, contact_id)
  SELECT loser.account_id, survivor.item_id, r.contact_id
  FROM mail_conversations loser
  JOIN mail_conversations survivor ON survivor.mailbox_id = loser.mailbox_id
    AND survivor.account_id = loser.account_id AND survivor.thread_id = NEW.thread_id
  JOIN deleted_contact_mail_relations r ON r.account_id = loser.account_id
    AND r.conversation_item_id = loser.item_id
  WHERE loser.mailbox_id = OLD.mailbox_id AND loser.thread_id = OLD.thread_id
  ON CONFLICT DO NOTHING;
END;
--> statement-breakpoint
-- Keep Mail IDs out of the ordinary contact Undo payload. The private rows
-- follow Mail merges and cascade on final Mail purge, even during Undo.
DROP TRIGGER remember_contact_item_relations;
--> statement-breakpoint
CREATE TRIGGER remember_contact_item_relations AFTER INSERT ON contact_deletions
BEGIN
  UPDATE contact_deletions SET item_relations = (
    SELECT json_object('workspaceId', w.workspace_id, 'neighbours', json((
      SELECT json_group_array(json_object('id', neighbour.id, 'kind', neighbour.kind, 'createdAt', neighbour.created_at))
      FROM (
        SELECT second_id AS id FROM item_relations WHERE account_id = w.account_id AND first_id = NEW.id
        UNION ALL
        SELECT first_id AS id FROM item_relations WHERE account_id = w.account_id AND second_id = NEW.id
      ) pair JOIN items neighbour ON neighbour.account_id = w.account_id AND neighbour.id = pair.id
      WHERE neighbour.kind <> 'mail-conversation'
    )))
    FROM private_contact_workspaces w JOIN items i ON i.account_id = w.account_id AND i.id = NEW.id
    WHERE w.account_id = NEW.directory_owner_id AND i.kind = 'contact' AND i.revision = NEW.revision
  ) WHERE id = NEW.id;

  INSERT INTO deleted_contact_mail_relations (account_id, conversation_item_id, contact_id)
  SELECT c.account_id, c.item_id, NEW.id
  FROM items i JOIN item_relations r ON r.account_id = i.account_id
    AND i.id IN (r.first_id, r.second_id)
  JOIN mail_conversations c ON c.account_id = r.account_id
    AND c.item_id = CASE WHEN r.first_id = i.id THEN r.second_id ELSE r.first_id END
  WHERE i.account_id = NEW.directory_owner_id AND i.id = NEW.id
    AND i.kind = 'contact' AND i.revision = NEW.revision;
END;
--> statement-breakpoint
DROP TRIGGER restore_directory_contact_item;
--> statement-breakpoint
CREATE TRIGGER restore_directory_contact_item AFTER DELETE ON contact_deletions
BEGIN
  INSERT INTO contact_item_publications
  SELECT OLD.directory_owner_id, OLD.id, coalesce(OLD.item_created_at, 0), unixepoch('subsec') * 1000
  WHERE OLD.expires_at > 0 AND EXISTS (
    SELECT 1 FROM people p WHERE p.id = OLD.id AND p.directory_owner_id = OLD.directory_owner_id
      AND p.account_id IS NULL AND p.revision <> OLD.revision
  );

  INSERT INTO item_relations (account_id, first_id, second_id)
  SELECT c.account_id, min(c.id, i.id), max(c.id, i.id)
  FROM workspace_contact_sources c
  JOIN json_each(OLD.item_relations, '$.neighbours') n
  JOIN workspace_items i ON i.workspace_id = c.workspace_id
    AND i.id = json_extract(n.value, '$.id') AND i.kind = json_extract(n.value, '$.kind')
    AND i.created_at = json_extract(n.value, '$.createdAt')
  JOIN items a ON a.account_id = c.account_id AND a.id = i.id
  WHERE c.account_id = OLD.directory_owner_id AND c.id = OLD.id AND c.revision <> OLD.revision
    AND OLD.expires_at > 0 AND c.workspace_id = json_extract(OLD.item_relations, '$.workspaceId')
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

  INSERT INTO item_relations (account_id, first_id, second_id)
  SELECT r.account_id, min(r.contact_id, r.conversation_item_id), max(r.contact_id, r.conversation_item_id)
  FROM deleted_contact_mail_relations r
  JOIN items i ON i.account_id = r.account_id AND i.id = r.contact_id
    AND i.kind = 'contact' AND i.revision <> OLD.revision
  WHERE r.account_id = OLD.directory_owner_id AND r.contact_id = OLD.id AND OLD.expires_at > 0
  ON CONFLICT DO NOTHING;

  DELETE FROM deleted_contact_mail_relations
  WHERE account_id = OLD.directory_owner_id AND contact_id = OLD.id;
END;
--> statement-breakpoint
-- Remove any historical keys naming Mail before a cascade could advance them.
-- A deleted public endpoint retains an item key. Legacy hidden views can
-- still have a live item even if they have never had an item key.
DELETE FROM item_changes AS k WHERE EXISTS (
  SELECT 1 FROM items i WHERE i.account_id = k.account_id AND i.kind = 'mail-conversation'
    AND (i.id = k.id OR (k.resource IN ('related', 'dependency') AND i.id = k.second_id))
) OR (k.resource IN ('related', 'dependency') AND (
  NOT EXISTS (SELECT 1 FROM item_changes i WHERE i.account_id = k.account_id AND i.resource = 'item' AND i.id = k.id AND i.second_id = '')
    AND NOT EXISTS (SELECT 1 FROM items i WHERE i.account_id = k.account_id AND i.id = k.id AND i.kind = 'view')
  OR NOT EXISTS (SELECT 1 FROM item_changes i WHERE i.account_id = k.account_id AND i.resource = 'item' AND i.id = k.second_id AND i.second_id = '')
    AND NOT EXISTS (SELECT 1 FROM items i WHERE i.account_id = k.account_id AND i.id = k.second_id AND i.kind = 'view')
));
--> statement-breakpoint
DELETE FROM workspace_item_changes AS k WHERE EXISTS (
  SELECT 1 FROM account_initial_workspaces w JOIN items i ON i.account_id = w.account_id
  WHERE w.workspace_id = k.workspace_id AND i.kind = 'mail-conversation'
    AND (i.id = k.id OR (k.resource IN ('related', 'dependency') AND i.id = k.second_id))
) OR (k.resource IN ('related', 'dependency') AND (
  NOT EXISTS (SELECT 1 FROM workspace_item_changes i WHERE i.workspace_id = k.workspace_id AND i.resource = 'item' AND i.id = k.id AND i.second_id = '')
    AND NOT EXISTS (SELECT 1 FROM workspace_items i WHERE i.workspace_id = k.workspace_id AND i.id = k.id AND i.kind = 'view')
  OR NOT EXISTS (SELECT 1 FROM workspace_item_changes i WHERE i.workspace_id = k.workspace_id AND i.resource = 'item' AND i.id = k.second_id AND i.second_id = '')
    AND NOT EXISTS (SELECT 1 FROM workspace_items i WHERE i.workspace_id = k.workspace_id AND i.id = k.second_id AND i.kind = 'view')
));
--> statement-breakpoint
CREATE TRIGGER discard_mail_item_change_keys BEFORE DELETE ON items
WHEN OLD.kind = 'mail-conversation'
BEGIN
  DELETE FROM item_changes WHERE account_id = OLD.account_id AND (
    id = OLD.id OR (resource IN ('related', 'dependency') AND second_id = OLD.id)
  );
  DELETE FROM workspace_item_changes
  WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id)
    AND (id = OLD.id OR (resource IN ('related', 'dependency') AND second_id = OLD.id));
END;
