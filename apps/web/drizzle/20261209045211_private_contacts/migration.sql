ALTER TABLE `people` ADD `directory_owner_id` text REFERENCES accounts(id) ON DELETE CASCADE;--> statement-breakpoint
UPDATE `people` SET `directory_owner_id` = 'owner' WHERE `account_id` IS NULL;--> statement-breakpoint
CREATE INDEX `people_directory_owner` ON `people` (`directory_owner_id`);--> statement-breakpoint
CREATE TABLE `__new_person_addresses` (
	`email` text NOT NULL,
	`owner_account_id` text NOT NULL,
	`person_id` text NOT NULL,
	CONSTRAINT `person_addresses_pk` PRIMARY KEY(`owner_account_id`, `email`),
	CONSTRAINT `fk_person_addresses_owner_account_id_accounts_id_fk` FOREIGN KEY (`owner_account_id`) REFERENCES `accounts`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_person_addresses_person_id_people_id_fk` FOREIGN KEY (`person_id`) REFERENCES `people`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO `__new_person_addresses` (`email`, `owner_account_id`, `person_id`)
SELECT lower(trim(a.email)), coalesce(p.directory_owner_id, p.account_id), a.person_id
FROM `person_addresses` a JOIN `people` p ON p.id = a.person_id;--> statement-breakpoint
DROP TABLE `person_addresses`;--> statement-breakpoint
ALTER TABLE `__new_person_addresses` RENAME TO `person_addresses`;--> statement-breakpoint
CREATE INDEX `person_addresses_person` ON `person_addresses` (`person_id`);--> statement-breakpoint
CREATE TABLE `__new_contact_deletions` (
	`id` text PRIMARY KEY,
	`receipt` text NOT NULL UNIQUE,
	`revision` text NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`photo` text,
	`avatar_style` text,
	`addresses` text NOT NULL,
	`domains` text NOT NULL,
	`expires_at` integer NOT NULL,
	`directory_owner_id` text NOT NULL,
	CONSTRAINT `fk_contact_deletions_directory_owner_id_accounts_id_fk` FOREIGN KEY (`directory_owner_id`) REFERENCES `accounts`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO `__new_contact_deletions` (`id`, `receipt`, `revision`, `name`, `kind`, `photo`, `avatar_style`, `addresses`, `domains`, `expires_at`, `directory_owner_id`)
SELECT `id`, `receipt`, `revision`, `name`, `kind`, `photo`, `avatar_style`, `addresses`, `domains`, `expires_at`, 'owner'
FROM `contact_deletions`;--> statement-breakpoint
DROP TABLE `contact_deletions`;--> statement-breakpoint
ALTER TABLE `__new_contact_deletions` RENAME TO `contact_deletions`;--> statement-breakpoint
CREATE INDEX `contact_deletions_expiry` ON `contact_deletions` (`expires_at`);--> statement-breakpoint
CREATE INDEX `contact_deletions_directory_owner` ON `contact_deletions` (`directory_owner_id`);
--> statement-breakpoint
DROP TRIGGER `mail_contact_version_insert`;--> statement-breakpoint
DROP TRIGGER `mail_contact_version_update`;--> statement-breakpoint
DROP TRIGGER `mail_contact_version_delete`;--> statement-breakpoint
-- Owner contacts and the owner profile still drive Mail enrichment.
CREATE TRIGGER `mail_contact_version_insert`
AFTER INSERT ON `people`
WHEN NEW.directory_owner_id = 'owner' OR NEW.account_id = 'owner'
BEGIN
  INSERT INTO mail_changes (mailbox_id, version) SELECT id, 1 FROM mailboxes WHERE true
  ON CONFLICT(mailbox_id) DO UPDATE SET version = version + 1;
END;
--> statement-breakpoint
CREATE TRIGGER `mail_contact_version_update`
AFTER UPDATE OF revision ON `people`
WHEN NEW.directory_owner_id = 'owner' OR NEW.account_id = 'owner'
BEGIN
  INSERT INTO mail_changes (mailbox_id, version) SELECT id, 1 FROM mailboxes WHERE true
  ON CONFLICT(mailbox_id) DO UPDATE SET version = version + 1;
END;
--> statement-breakpoint
CREATE TRIGGER `mail_contact_version_delete`
AFTER DELETE ON `people`
WHEN OLD.directory_owner_id = 'owner' OR OLD.account_id = 'owner'
BEGIN
  INSERT INTO mail_changes (mailbox_id, version) SELECT id, 1 FROM mailboxes WHERE true
  ON CONFLICT(mailbox_id) DO UPDATE SET version = version + 1;
END;
