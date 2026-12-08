-- Preserve the access the owner had before assignments applied to them.
INSERT INTO mailbox_grants (account_id, mailbox_id, can_read, can_send_as, can_manage)
SELECT 'owner', b.id, 1, coalesce(a.can_send = 1 AND identity.owner_account_id = 'owner', 0), 1
FROM mail_inbound_routes r
JOIN mailboxes b ON b.id = r.mailbox_id
LEFT JOIN mailbox_addresses a ON a.address = r.address
LEFT JOIN mailboxes identity ON identity.id = a.mailbox_id
WHERE b.owner_account_id = 'owner' AND b.id <> 'personal'
ON CONFLICT (account_id, mailbox_id) DO UPDATE SET
  can_read = excluded.can_read,
  can_send_as = excluded.can_send_as,
  can_manage = excluded.can_manage;
--> statement-breakpoint
UPDATE mailbox_grants SET can_read = 0
WHERE account_id <> 'owner' AND mailbox_id IN (
  SELECT r.mailbox_id FROM mail_inbound_routes r
  JOIN oneapp_auth_identifiers i ON r.address = lower(trim(i.value))
  WHERE i.subject_id = 'owner' AND i.namespace = 'email' AND i.active = 1
);
