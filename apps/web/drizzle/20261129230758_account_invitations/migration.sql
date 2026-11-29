CREATE TABLE `account_invitations` (
	`account_id` text PRIMARY KEY,
	`email` text NOT NULL,
	`digest` text NOT NULL UNIQUE,
	`expires_at` integer NOT NULL,
	`consumed_at` integer,
	`redemption_id` text
);
--> statement-breakpoint
CREATE INDEX `account_invitations_email` ON `account_invitations` (`email`);
--> statement-breakpoint
-- Claim the invitation in the same D1 batch that creates the auth subject,
-- identifier and password. A failed registration rolls back the claim.
CREATE TRIGGER account_invitation_claim
BEFORE INSERT ON accounts
WHEN EXISTS (SELECT 1 FROM account_invitations WHERE account_id = NEW.id)
BEGIN
  UPDATE account_invitations
  SET consumed_at = CAST(unixepoch('subsec') * 1000 AS INTEGER), redemption_id = NEW.security_revision
  WHERE account_id = NEW.id AND consumed_at IS NULL
    AND expires_at > CAST(unixepoch('subsec') * 1000 AS INTEGER);
  SELECT CASE WHEN changes() <> 1 THEN RAISE(ABORT, 'Invitation unavailable') END;
END;

--> statement-breakpoint
-- A final consent request may be in flight while an account is disabled.
CREATE TRIGGER oauth_inactive_account_grant
AFTER INSERT ON yielded_oauth_server
WHEN EXISTS (
  SELECT 1 FROM accounts WHERE id = json_extract(NEW.payload, '$.subjectId') AND active = 0
)
BEGIN
  UPDATE yielded_oauth_server SET revoked = 1
  WHERE namespace = NEW.namespace AND grant_id = NEW.grant_id;
END;
