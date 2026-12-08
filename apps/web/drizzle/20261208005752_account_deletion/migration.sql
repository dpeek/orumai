CREATE TABLE `account_deletion_objects` (
	`account_id` text NOT NULL,
	`bucket` text NOT NULL,
	`key` text NOT NULL,
	CONSTRAINT `account_deletion_objects_pk` PRIMARY KEY(`account_id`, `bucket`, `key`),
	CONSTRAINT `fk_account_deletion_objects_account_id_account_deletions_account_id_fk` FOREIGN KEY (`account_id`) REFERENCES `account_deletions`(`account_id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `account_deletions` (
	`account_id` text PRIMARY KEY,
	`email` text,
	`chat_recipients` text NOT NULL,
	`mailboxes` text NOT NULL,
	`mailbox_sockets` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `account_object_writes` (
	`id` text PRIMARY KEY,
	`account_id` text NOT NULL,
	`bucket` text NOT NULL,
	`key` text NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `chat_conversations` ADD `last_sequence` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `personal_vault_attachment_cleanup` ADD `owner_id` text;--> statement-breakpoint
ALTER TABLE `personal_vault_attachments` ADD `owner_id` text;--> statement-breakpoint
CREATE INDEX `account_object_writes_account` ON `account_object_writes` (`account_id`);
--> statement-breakpoint
UPDATE chat_conversations SET last_sequence = COALESCE(
  (SELECT max(sequence) FROM chat_messages WHERE conversation_id = chat_conversations.id), 0
);
--> statement-breakpoint
CREATE TRIGGER chat_message_watermark
AFTER INSERT ON chat_messages
BEGIN
  UPDATE chat_conversations SET last_sequence = max(last_sequence, NEW.sequence)
  WHERE id = NEW.conversation_id;
END;
--> statement-breakpoint
UPDATE personal_vault_attachments SET owner_id = (
  SELECT v.owner_id FROM personal_vault_logins i JOIN personal_vaults v ON v.id = i.vault_id
  WHERE i.id = personal_vault_attachments.item_id
);
--> statement-breakpoint
DROP TRIGGER personal_vault_attachment_delete;
--> statement-breakpoint
CREATE TRIGGER personal_vault_attachment_delete
AFTER DELETE ON personal_vault_attachments
BEGIN
  INSERT INTO personal_vault_attachment_cleanup (id, owner_id, delete_after)
  VALUES (OLD.id, OLD.owner_id,
    CAST(unixepoch('subsec') * 1000 AS INTEGER) + CASE WHEN OLD.ready_at IS NULL THEN 300000 ELSE 0 END);
END;
--> statement-breakpoint
-- An invited registration must still claim its invitation if it read it before deletion.
DROP TRIGGER account_invitation_claim;
--> statement-breakpoint
CREATE TRIGGER account_invitation_claim
BEFORE INSERT ON accounts
WHEN NEW.security_revision GLOB 'invited:*' OR EXISTS (SELECT 1 FROM account_invitations WHERE account_id = NEW.id)
BEGIN
  UPDATE account_invitations
  SET consumed_at = CAST(unixepoch('subsec') * 1000 AS INTEGER), redemption_id = CASE WHEN NEW.security_revision GLOB 'invited:*' THEN substr(NEW.security_revision, 9) ELSE NEW.security_revision END
  WHERE account_id = NEW.id AND consumed_at IS NULL
    AND expires_at > CAST(unixepoch('subsec') * 1000 AS INTEGER);
  SELECT CASE WHEN changes() <> 1 THEN RAISE(ABORT, 'Invitation unavailable') END;
END;
--> statement-breakpoint
CREATE TRIGGER file_objects_account_required
BEFORE INSERT ON file_objects
WHEN NEW.account_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id)
BEGIN
  SELECT RAISE(ABORT, 'Account unavailable');
END;
--> statement-breakpoint
CREATE TRIGGER task_attachment_drafts_account_required
BEFORE INSERT ON task_attachment_drafts
WHEN NEW.account_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id)
BEGIN
  SELECT RAISE(ABORT, 'Account unavailable');
END;
--> statement-breakpoint
CREATE TRIGGER oneapp_auth_sessions_account_required
BEFORE INSERT ON oneapp_auth_sessions
WHEN NEW.subject_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM accounts WHERE id = NEW.subject_id)
BEGIN
  SELECT RAISE(ABORT, 'Account unavailable');
END;
--> statement-breakpoint
CREATE TRIGGER oneapp_auth_pending_account_required
BEFORE INSERT ON oneapp_auth_pending
WHEN NEW.subject_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM accounts WHERE id = NEW.subject_id)
BEGIN
  SELECT RAISE(ABORT, 'Account unavailable');
END;
--> statement-breakpoint
CREATE TRIGGER oauth_grant_deleted_account
BEFORE UPDATE OF payload ON yielded_oauth_server
WHEN json_extract(NEW.payload, '$.subjectId') IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM accounts WHERE id = json_extract(NEW.payload, '$.subjectId'))
BEGIN
  SELECT RAISE(ABORT, 'Account unavailable');
END;
--> statement-breakpoint
CREATE TRIGGER oauth_insert_deleted_account
BEFORE INSERT ON yielded_oauth_server
WHEN json_extract(NEW.payload, '$.subjectId') IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM accounts WHERE id = json_extract(NEW.payload, '$.subjectId'))
BEGIN
  SELECT RAISE(ABORT, 'Account unavailable');
END;
--> statement-breakpoint
CREATE TRIGGER teams_remove_promoted_membership
AFTER UPDATE OF owner_id ON teams
WHEN OLD.owner_id <> NEW.owner_id
BEGIN
  DELETE FROM team_memberships WHERE team_id = NEW.id AND account_id = NEW.owner_id;
END;
--> statement-breakpoint
CREATE TRIGGER chat_channels_remove_promoted_membership
AFTER UPDATE OF owner_id ON chat_channels
WHEN OLD.owner_id <> NEW.owner_id
BEGIN
  DELETE FROM chat_channel_memberships WHERE channel_id = NEW.id AND account_id = NEW.owner_id;
END;
--> statement-breakpoint
CREATE TRIGGER task_views_account_required
BEFORE INSERT ON task_views
WHEN NOT EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id)
BEGIN
  SELECT RAISE(ABORT, 'Account unavailable');
END;
--> statement-breakpoint
CREATE TRIGGER oneapp_auth_identifiers_account_required
BEFORE INSERT ON oneapp_auth_identifiers
WHEN NOT EXISTS (SELECT 1 FROM accounts WHERE id = NEW.subject_id)
BEGIN
  SELECT RAISE(ABORT, 'Account unavailable');
END;
--> statement-breakpoint
CREATE TRIGGER oneapp_auth_credentials_account_required
BEFORE INSERT ON oneapp_auth_credentials
WHEN NOT EXISTS (SELECT 1 FROM accounts WHERE id = NEW.subject_id)
BEGIN
  SELECT RAISE(ABORT, 'Account unavailable');
END;
--> statement-breakpoint
CREATE TRIGGER oneapp_auth_emailCredentials_account_required
BEFORE INSERT ON oneapp_auth_emailCredentials
WHEN NOT EXISTS (SELECT 1 FROM accounts WHERE id = NEW.subject_id)
BEGIN
  SELECT RAISE(ABORT, 'Account unavailable');
END;
--> statement-breakpoint
CREATE TRIGGER oneapp_auth_passwords_account_required
BEFORE INSERT ON oneapp_auth_passwords
WHEN NOT EXISTS (SELECT 1 FROM accounts WHERE id = NEW.subject_id)
BEGIN
  SELECT RAISE(ABORT, 'Account unavailable');
END;
--> statement-breakpoint
CREATE TRIGGER auth_proof_deleted_account
BEFORE INSERT ON oneapp_auth_proofs
WHEN json_extract(NEW.binding, '$.revision.subjectId') IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM accounts WHERE id = json_extract(NEW.binding, '$.revision.subjectId'))
BEGIN
  SELECT RAISE(ABORT, 'Account unavailable');
END;
