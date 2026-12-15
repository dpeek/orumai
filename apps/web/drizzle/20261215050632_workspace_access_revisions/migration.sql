CREATE TRIGGER account_item_reader_active_update AFTER UPDATE OF active ON accounts
WHEN NEW.active <> OLD.active
BEGIN
  UPDATE workspace_item_readers SET revision = lower(hex(randomblob(16)))
  WHERE account_id = NEW.id;
END;
--> statement-breakpoint
DROP TRIGGER teams_item_reader_owner_update;
--> statement-breakpoint
CREATE TRIGGER teams_item_reader_owner_update AFTER UPDATE OF owner_id ON teams
WHEN NEW.owner_id <> OLD.owner_id
BEGIN
  DELETE FROM workspace_item_readers WHERE workspace_id = OLD.id AND account_id = OLD.owner_id
    AND NOT EXISTS (
      SELECT 1 FROM team_memberships m WHERE m.team_id = OLD.id
        AND m.account_id = OLD.owner_id AND m.accepted_at IS NOT NULL
    );
  UPDATE workspace_item_readers SET revision = lower(hex(randomblob(16)))
    WHERE workspace_id = OLD.id AND account_id = OLD.owner_id;
  INSERT INTO workspace_item_readers (workspace_id, account_id)
  VALUES (NEW.id, NEW.owner_id)
  ON CONFLICT (workspace_id, account_id) DO UPDATE SET revision = excluded.revision;
END;
