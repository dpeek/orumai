CREATE TABLE `workspace_item_readers` (
	`workspace_id` text NOT NULL,
	`account_id` text NOT NULL,
	`revision` text DEFAULT (lower(hex(randomblob(16)))) NOT NULL,
	CONSTRAINT `workspace_item_readers_pk` PRIMARY KEY(`workspace_id`, `account_id`),
	CONSTRAINT `fk_workspace_item_readers_workspace_id_teams_id_fk` FOREIGN KEY (`workspace_id`) REFERENCES `teams`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_workspace_item_readers_account_id_accounts_id_fk` FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `workspace_item_readers_account` ON `workspace_item_readers` (`account_id`);
--> statement-breakpoint
INSERT INTO workspace_item_readers (workspace_id, account_id)
SELECT id, owner_id FROM teams;
--> statement-breakpoint
CREATE TRIGGER teams_item_reader_insert AFTER INSERT ON teams
BEGIN
  INSERT INTO workspace_item_readers (workspace_id, account_id)
  VALUES (NEW.id, NEW.owner_id);
END;
--> statement-breakpoint
CREATE TRIGGER teams_item_reader_owner_update AFTER UPDATE OF owner_id ON teams
WHEN NEW.owner_id <> OLD.owner_id
BEGIN
  DELETE FROM workspace_item_readers WHERE workspace_id = OLD.id AND account_id = OLD.owner_id;
  INSERT INTO workspace_item_readers (workspace_id, account_id)
  VALUES (NEW.id, NEW.owner_id)
  ON CONFLICT (workspace_id, account_id) DO UPDATE SET revision = excluded.revision;
END;
--> statement-breakpoint
CREATE TRIGGER membership_item_reader_delete AFTER DELETE ON team_memberships
BEGIN
  DELETE FROM workspace_item_readers WHERE workspace_id = OLD.team_id AND account_id = OLD.account_id
    AND NOT EXISTS (SELECT 1 FROM teams WHERE id = OLD.team_id AND owner_id = OLD.account_id);
END;
--> statement-breakpoint
CREATE TRIGGER membership_item_reader_update AFTER UPDATE ON team_memberships
WHEN NEW.accepted_at IS NOT OLD.accepted_at OR NEW.invitation_id <> OLD.invitation_id
  OR NEW.team_id <> OLD.team_id OR NEW.account_id <> OLD.account_id
BEGIN
  DELETE FROM workspace_item_readers WHERE workspace_id = OLD.team_id AND account_id = OLD.account_id
    AND NOT EXISTS (SELECT 1 FROM teams WHERE id = OLD.team_id AND owner_id = OLD.account_id);
END;
