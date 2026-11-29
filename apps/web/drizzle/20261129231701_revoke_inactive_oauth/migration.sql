-- Consent binds a pending grant to an account. Leave a grant revoked if that
-- binding arrives after the operator has disabled the account.
CREATE TRIGGER oauth_inactive_account_grant_transition
AFTER UPDATE OF payload ON yielded_oauth_server
WHEN NEW.revoked = 0 AND EXISTS (
  SELECT 1 FROM accounts WHERE id = json_extract(NEW.payload, '$.subjectId') AND active = 0
)
BEGIN
  UPDATE yielded_oauth_server SET revoked = 1
  WHERE namespace = NEW.namespace AND grant_id = NEW.grant_id;
END;
