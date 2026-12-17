CREATE TABLE `initial_workspace_sharing` (
	`private_workspace_id` text PRIMARY KEY NOT NULL,
	`shared_workspace_id` text NOT NULL UNIQUE,
	CONSTRAINT `fk_initial_workspace_sharing_private_workspace_id_account_initial_workspaces_workspace_id_fk` FOREIGN KEY (`private_workspace_id`) REFERENCES `account_initial_workspaces`(`workspace_id`) ON DELETE CASCADE,
	CONSTRAINT `fk_initial_workspace_sharing_shared_workspace_id_teams_id_fk` FOREIGN KEY (`shared_workspace_id`) REFERENCES `teams`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
-- Keep the shared area attached to its original owner, including when the
-- previous Worker serves workspace ownership requests during a rollback.
CREATE TRIGGER keep_initial_workspace_shared_area_owner
BEFORE UPDATE OF owner_id ON teams
WHEN NEW.owner_id <> OLD.owner_id AND EXISTS (
  SELECT 1 FROM initial_workspace_sharing WHERE shared_workspace_id = OLD.id
)
BEGIN
  SELECT RAISE(ABORT, 'Initial workspace shared area ownership is immutable');
END;
