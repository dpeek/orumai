CREATE TABLE `mailbox_grants` (
	`account_id` text NOT NULL,
	`mailbox_id` text NOT NULL,
	`can_read` integer NOT NULL,
	`can_send_as` integer NOT NULL,
	`can_manage` integer NOT NULL,
	CONSTRAINT `mailbox_grants_pk` PRIMARY KEY(`account_id`, `mailbox_id`),
	CONSTRAINT `fk_mailbox_grants_account_id_accounts_id_fk` FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_mailbox_grants_mailbox_id_mailboxes_id_fk` FOREIGN KEY (`mailbox_id`) REFERENCES `mailboxes`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
-- Keep legacy storage, links, and authorized sending identities at their
-- original IDs. The root store can also contain older, unindexed R2 objects.
CREATE TABLE _mailbox_route_split (
  address text PRIMARY KEY,
  old_mailbox_id text NOT NULL,
  new_mailbox_id text NOT NULL
);
--> statement-breakpoint
INSERT INTO _mailbox_route_split (address, old_mailbox_id, new_mailbox_id)
SELECT route.address, route.mailbox_id, 'receiving-' || lower(hex(randomblob(16)))
FROM mail_inbound_routes route
WHERE route.mailbox_id = 'personal'
   OR (SELECT count(*) FROM mail_inbound_routes WHERE mailbox_id = route.mailbox_id) > 1
   OR EXISTS (
     SELECT 1 FROM mail_index_messages m
     WHERE m.mailbox_id = route.mailbox_id AND m.folder = 'inbox'
       AND lower(trim(m.envelope_recipient)) IS NOT route.address
   );
--> statement-breakpoint
INSERT INTO mailboxes (id, owner_account_id, name)
SELECT split.new_mailbox_id, b.owner_account_id, split.address
FROM _mailbox_route_split split JOIN mailboxes b ON b.id = split.old_mailbox_id;
--> statement-breakpoint
INSERT INTO mail_sender_rules (mailbox_id, address, priority)
SELECT split.new_mailbox_id, rules.address, rules.priority
FROM _mailbox_route_split split JOIN mail_sender_rules rules ON rules.mailbox_id = split.old_mailbox_id;
--> statement-breakpoint
INSERT INTO mail_sender_avatars (mailbox_id, address, kind)
SELECT split.new_mailbox_id, rules.address, rules.kind
FROM _mailbox_route_split split JOIN mail_sender_avatars rules ON rules.mailbox_id = split.old_mailbox_id;
--> statement-breakpoint
UPDATE mail_inbound_routes
SET mailbox_id = (SELECT new_mailbox_id FROM _mailbox_route_split WHERE address = mail_inbound_routes.address)
WHERE address IN (SELECT address FROM _mailbox_route_split);
--> statement-breakpoint
DROP TABLE _mailbox_route_split;
--> statement-breakpoint
DROP INDEX IF EXISTS `mail_inbound_routes_mailbox`;--> statement-breakpoint
CREATE UNIQUE INDEX `mail_inbound_routes_one_address` ON `mail_inbound_routes` (`mailbox_id`);
