-- Commit invitation retirement with the new email identifier and password.
-- An invited registration still claims its own invitation by account ID.
CREATE TRIGGER retire_registered_account_invitations
AFTER INSERT ON oneapp_auth_identifiers
WHEN NEW.namespace = 'email' AND NEW.active = 1 AND NEW.verified_at IS NULL
BEGIN
  UPDATE account_invitations SET expires_at = 0
  WHERE email = NEW.value AND account_id <> NEW.subject_id
    AND consumed_at IS NULL AND expires_at > CAST(unixepoch('subsec') * 1000 AS INTEGER);
END;
