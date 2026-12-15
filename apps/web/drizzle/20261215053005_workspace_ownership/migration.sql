CREATE TRIGGER keep_initial_workspace_owner
BEFORE UPDATE OF owner_id ON teams
WHEN NEW.owner_id <> OLD.owner_id
  AND EXISTS (SELECT 1 FROM account_initial_workspaces WHERE workspace_id = OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'Initial workspace ownership is immutable');
END;
--> statement-breakpoint
-- Drafts and cleanup receipts can survive independently of a workspace task.
-- Protect them before the account deletion batch can cascade through teams.
DROP TRIGGER protect_workspace_content_on_account_deletion;
--> statement-breakpoint
CREATE TRIGGER protect_workspace_content_on_account_deletion
BEFORE INSERT ON account_deletions
WHEN EXISTS (
  SELECT 1 FROM teams t WHERE t.owner_id = NEW.account_id
    AND NOT EXISTS (SELECT 1 FROM account_initial_workspaces m
      WHERE m.workspace_id = t.id AND m.account_id = NEW.account_id)
    AND (
      EXISTS (SELECT 1 FROM workspace_links WHERE workspace_id = t.id)
      OR EXISTS (SELECT 1 FROM workspace_file_objects WHERE workspace_id = t.id)
      OR EXISTS (SELECT 1 FROM workspace_task_attachment_drafts WHERE workspace_id = t.id)
      OR EXISTS (SELECT 1 FROM workspace_deleted_task_attachments WHERE workspace_id = t.id)
    )
)
BEGIN
  SELECT RAISE(ABORT, 'Account owns a shared or populated workspace');
END;
