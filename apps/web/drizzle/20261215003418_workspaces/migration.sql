CREATE TABLE `account_initial_workspaces` (
	`account_id` text PRIMARY KEY NOT NULL,
	`workspace_id` text DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) ||
      '-4' || substr(hex(randomblob(2)), 2) || '-' ||
      substr('89ab', (random() & 3) + 1, 1) || substr(hex(randomblob(2)), 2) ||
      '-' || hex(randomblob(6)))) NOT NULL UNIQUE,
	CONSTRAINT `fk_account_initial_workspaces_account_id_accounts_id_fk` FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_account_initial_workspaces_workspace_id_teams_id_fk` FOREIGN KEY (`workspace_id`) REFERENCES `teams`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `workspace_items` (
	`workspace_id` text NOT NULL,
	`id` text NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`revision` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `workspace_items_pk` PRIMARY KEY(`workspace_id`, `id`),
	CONSTRAINT `fk_workspace_items_workspace_id_teams_id_fk` FOREIGN KEY (`workspace_id`) REFERENCES `teams`(`id`) ON DELETE RESTRICT
);
--> statement-breakpoint
-- Creating the association and its workspace is one statement, including the backfill.
CREATE TRIGGER create_initial_workspace
AFTER INSERT ON account_initial_workspaces
BEGIN
  INSERT INTO teams (id, name, owner_id)
  VALUES (NEW.workspace_id, 'My workspace', NEW.account_id);
END;
--> statement-breakpoint
-- Account invitations alone do not insert an account. Older Workers and all
-- registration paths get the same workspace when the account is created.
CREATE TRIGGER provision_account_workspace
AFTER INSERT ON accounts
BEGIN
  INSERT INTO account_initial_workspaces (account_id) VALUES (NEW.id);
END;
--> statement-breakpoint
INSERT INTO account_initial_workspaces (account_id) SELECT id FROM accounts;
--> statement-breakpoint
-- Previous Workers do not know about initial workspaces. Their direct adds
-- and invitations both insert into this table.
CREATE TRIGGER protect_initial_workspace_membership
BEFORE INSERT ON team_memberships
WHEN EXISTS (SELECT 1 FROM account_initial_workspaces WHERE workspace_id = NEW.team_id)
BEGIN
  SELECT RAISE(ABORT, 'Initial workspace membership is unavailable');
END;
--> statement-breakpoint
-- The manifest insert begins the deletion batch in both Worker versions.
-- Accepted memberships count even when the member account is disabled.
CREATE TRIGGER protect_owned_workspaces_on_account_deletion
BEFORE INSERT ON account_deletions
WHEN EXISTS (
  SELECT 1 FROM teams t WHERE t.owner_id = NEW.account_id AND (
    EXISTS (SELECT 1 FROM workspace_items i WHERE i.workspace_id = t.id)
    OR EXISTS (
      SELECT 1 FROM team_memberships m WHERE m.team_id = t.id
        AND m.account_id <> NEW.account_id AND m.accepted_at IS NOT NULL
    )
  )
)
BEGIN
  SELECT RAISE(ABORT, 'Account owns a shared or populated workspace');
END;
