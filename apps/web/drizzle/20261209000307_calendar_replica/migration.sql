CREATE TABLE `calendar_replica_changes` (
	`account_id` text NOT NULL,
	`resource` text NOT NULL,
	`id` text NOT NULL,
	`version` integer NOT NULL,
	CONSTRAINT `calendar_replica_changes_pk` PRIMARY KEY(`account_id`, `resource`, `id`),
	CONSTRAINT `fk_calendar_replica_changes_account_id_accounts_id_fk` FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `calendar_replica_clocks` (
	`account_id` text PRIMARY KEY,
	`version` integer NOT NULL,
	CONSTRAINT `fk_calendar_replica_clocks_account_id_accounts_id_fk` FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `calendar_replica_version` ON `calendar_replica_changes` (`account_id`,`version`);
--> statement-breakpoint
INSERT INTO calendar_replica_changes (account_id, resource, id, version)
SELECT account_id, 'calendar', id, 0 FROM calendars;
--> statement-breakpoint
CREATE TRIGGER calendars_replica_insert AFTER INSERT ON calendars
BEGIN
  INSERT INTO calendar_replica_clocks (account_id, version) VALUES (NEW.account_id, 1)
    ON CONFLICT (account_id) DO UPDATE SET version = version + 1;
  INSERT INTO calendar_replica_changes (account_id, resource, id, version)
    SELECT account_id, 'calendar', NEW.id, version FROM calendar_replica_clocks
    WHERE account_id = NEW.account_id
    ON CONFLICT (account_id, resource, id) DO UPDATE SET version = excluded.version;
END;
--> statement-breakpoint
CREATE TRIGGER calendars_replica_update AFTER UPDATE ON calendars
WHEN OLD.name IS NOT NEW.name OR OLD.color IS NOT NEW.color
  OR (OLD.feed_url IS NULL) IS NOT (NEW.feed_url IS NULL)
  OR OLD.feed_updated_at IS NOT NEW.feed_updated_at
  OR (OLD.feed_failures > 0) IS NOT (NEW.feed_failures > 0)
BEGIN
  INSERT INTO calendar_replica_clocks (account_id, version) VALUES (NEW.account_id, 1)
    ON CONFLICT (account_id) DO UPDATE SET version = version + 1;
  INSERT INTO calendar_replica_changes (account_id, resource, id, version)
    SELECT account_id, 'calendar', NEW.id, version FROM calendar_replica_clocks
    WHERE account_id = NEW.account_id
    ON CONFLICT (account_id, resource, id) DO UPDATE SET version = excluded.version;
END;
--> statement-breakpoint
CREATE TRIGGER calendars_replica_delete AFTER DELETE ON calendars
WHEN EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id)
BEGIN
  INSERT INTO calendar_replica_clocks (account_id, version) VALUES (OLD.account_id, 1)
    ON CONFLICT (account_id) DO UPDATE SET version = version + 1;
  INSERT INTO calendar_replica_changes (account_id, resource, id, version)
    SELECT account_id, 'calendar', OLD.id, version FROM calendar_replica_clocks
    WHERE account_id = OLD.account_id
    ON CONFLICT (account_id, resource, id) DO UPDATE SET version = excluded.version;
END;
--> statement-breakpoint
INSERT INTO calendar_replica_changes (account_id, resource, id, version)
SELECT account_id, 'event', id, 0 FROM calendar_events WHERE deleted = 0;
--> statement-breakpoint
CREATE TRIGGER calendar_events_replica_insert AFTER INSERT ON calendar_events
BEGIN
  INSERT INTO calendar_replica_clocks (account_id, version) VALUES (NEW.account_id, 1)
    ON CONFLICT (account_id) DO UPDATE SET version = version + 1;
  INSERT INTO calendar_replica_changes (account_id, resource, id, version)
    SELECT account_id, 'event', NEW.id, version FROM calendar_replica_clocks
    WHERE account_id = NEW.account_id
    ON CONFLICT (account_id, resource, id) DO UPDATE SET version = excluded.version;
END;
--> statement-breakpoint
CREATE TRIGGER calendar_events_replica_update AFTER UPDATE ON calendar_events
WHEN OLD.revision IS NOT NEW.revision OR OLD.deleted IS NOT NEW.deleted OR OLD.calendar_id IS NOT NEW.calendar_id
BEGIN
  INSERT INTO calendar_replica_clocks (account_id, version) VALUES (NEW.account_id, 1)
    ON CONFLICT (account_id) DO UPDATE SET version = version + 1;
  INSERT INTO calendar_replica_changes (account_id, resource, id, version)
    SELECT account_id, 'event', NEW.id, version FROM calendar_replica_clocks
    WHERE account_id = NEW.account_id
    ON CONFLICT (account_id, resource, id) DO UPDATE SET version = excluded.version;
END;
--> statement-breakpoint
CREATE TRIGGER calendar_events_replica_delete AFTER DELETE ON calendar_events
WHEN EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id)
BEGIN
  INSERT INTO calendar_replica_clocks (account_id, version) VALUES (OLD.account_id, 1)
    ON CONFLICT (account_id) DO UPDATE SET version = version + 1;
  INSERT INTO calendar_replica_changes (account_id, resource, id, version)
    SELECT account_id, 'event', OLD.id, version FROM calendar_replica_clocks
    WHERE account_id = OLD.account_id
    ON CONFLICT (account_id, resource, id) DO UPDATE SET version = excluded.version;
END;
