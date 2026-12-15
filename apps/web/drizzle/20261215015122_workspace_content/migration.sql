CREATE TABLE `workspace_file_objects` (
	`key` text PRIMARY KEY,
	`workspace_id` text NOT NULL,
	`item_id` text NOT NULL,
	`image_id` text,
	`kind` text NOT NULL,
	`state` text NOT NULL,
	`expires_at` integer,
	CONSTRAINT `fk_workspace_file_objects_workspace_id_teams_id_fk` FOREIGN KEY (`workspace_id`) REFERENCES `teams`(`id`) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE TABLE `workspace_files` (
	`workspace_id` text NOT NULL,
	`item_id` text NOT NULL,
	`media_type` text NOT NULL,
	`size` integer NOT NULL,
	`preview_type` text,
	`document_key` text,
	`upload_key` text UNIQUE,
	CONSTRAINT `workspace_files_pk` PRIMARY KEY(`workspace_id`, `item_id`),
	CONSTRAINT `fk_workspace_files_workspace_id_item_id_workspace_items_workspace_id_id_fk` FOREIGN KEY (`workspace_id`,`item_id`) REFERENCES `workspace_items`(`workspace_id`,`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `workspace_links` (
	`workspace_id` text NOT NULL,
	`id` text NOT NULL,
	`url` text NOT NULL,
	`saved_at` integer NOT NULL,
	CONSTRAINT `workspace_links_pk` PRIMARY KEY(`workspace_id`, `id`),
	CONSTRAINT `fk_workspace_links_workspace_id_teams_id_fk` FOREIGN KEY (`workspace_id`) REFERENCES `teams`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `workspace_file_objects_item` ON `workspace_file_objects` (`workspace_id`,`item_id`,`image_id`);--> statement-breakpoint
CREATE INDEX `workspace_file_objects_expiration` ON `workspace_file_objects` (`expires_at`);--> statement-breakpoint
CREATE INDEX `workspace_files_document_key` ON `workspace_files` (`document_key`);--> statement-breakpoint
CREATE INDEX `workspace_links_saved_at` ON `workspace_links` (`workspace_id`,`saved_at`,`id`);--> statement-breakpoint
-- Keep the old writers and their item revision, cursor and legacy ID behavior.
INSERT INTO workspace_links (workspace_id, id, url, saved_at)
SELECT m.workspace_id, l.id, l.url, l.saved_at
FROM links l LEFT JOIN account_initial_workspaces m ON m.account_id = l.owner_id;
--> statement-breakpoint
INSERT INTO workspace_files (workspace_id, item_id, media_type, size, preview_type, document_key, upload_key)
SELECT m.workspace_id, f.item_id, f.media_type, f.size, f.preview_type, f.document_key,
  CASE WHEN f.document_key IS NULL THEN f.account_id || '/' || f.item_id END
FROM files f LEFT JOIN account_initial_workspaces m ON m.account_id = f.account_id;
--> statement-breakpoint
-- Project chat still owns its objects through its project. Keep even expired
-- and itemless document reservations, which the existing collector can retry.
INSERT INTO workspace_file_objects (key, workspace_id, item_id, image_id, kind, state, expires_at)
SELECT o.key, m.workspace_id, o.item_id,
  CASE WHEN o.kind = 'image' THEN substr(o.key, length('document-images/' || o.account_id || '/' || o.item_id || '/') + 1) END,
  o.kind, o.state, o.expires_at
FROM file_objects o JOIN account_initial_workspaces m ON m.account_id = o.account_id
WHERE o.kind <> 'project-chat-image';
--> statement-breakpoint
CREATE TRIGGER links_workspace_insert AFTER INSERT ON links
BEGIN
  INSERT INTO workspace_links (workspace_id, id, url, saved_at)
  VALUES ((SELECT workspace_id FROM account_initial_workspaces WHERE account_id = NEW.owner_id), NEW.id, NEW.url, NEW.saved_at);
END;
--> statement-breakpoint
CREATE TRIGGER links_workspace_update AFTER UPDATE OF url, saved_at ON links
BEGIN
  UPDATE workspace_links SET url = NEW.url, saved_at = NEW.saved_at
  WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.owner_id) AND id = OLD.id;
END;
--> statement-breakpoint
CREATE TRIGGER links_workspace_delete AFTER DELETE ON links
BEGIN
  DELETE FROM workspace_links WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.owner_id) AND id = OLD.id;
END;
--> statement-breakpoint
CREATE TRIGGER files_workspace_insert AFTER INSERT ON files
BEGIN
  INSERT INTO workspace_files (workspace_id, item_id, media_type, size, preview_type, document_key, upload_key)
  VALUES ((SELECT workspace_id FROM account_initial_workspaces WHERE account_id = NEW.account_id), NEW.item_id,
    NEW.media_type, NEW.size, NEW.preview_type, NEW.document_key,
    CASE WHEN NEW.document_key IS NULL THEN NEW.account_id || '/' || NEW.item_id END);
END;
--> statement-breakpoint
CREATE TRIGGER files_workspace_update AFTER UPDATE ON files
BEGIN
  DELETE FROM workspace_files
  WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id) AND item_id = OLD.item_id
    AND (OLD.account_id IS NOT NEW.account_id OR OLD.item_id IS NOT NEW.item_id);
  INSERT INTO workspace_files (workspace_id, item_id, media_type, size, preview_type, document_key, upload_key)
  VALUES ((SELECT workspace_id FROM account_initial_workspaces WHERE account_id = NEW.account_id), NEW.item_id,
    NEW.media_type, NEW.size, NEW.preview_type, NEW.document_key,
    CASE WHEN NEW.document_key IS NULL THEN NEW.account_id || '/' || NEW.item_id END)
  ON CONFLICT (workspace_id, item_id) DO UPDATE SET media_type = excluded.media_type, size = excluded.size,
    preview_type = excluded.preview_type, document_key = excluded.document_key, upload_key = excluded.upload_key;
END;
--> statement-breakpoint
CREATE TRIGGER files_workspace_delete AFTER DELETE ON files
BEGIN
  DELETE FROM workspace_files WHERE workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id) AND item_id = OLD.item_id;
END;
--> statement-breakpoint
CREATE TRIGGER file_objects_workspace_insert AFTER INSERT ON file_objects
WHEN NEW.kind <> 'project-chat-image' AND EXISTS (SELECT 1 FROM account_initial_workspaces WHERE account_id = NEW.account_id)
BEGIN
  INSERT INTO workspace_file_objects (key, workspace_id, item_id, image_id, kind, state, expires_at)
  VALUES (NEW.key, (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = NEW.account_id), NEW.item_id,
    CASE WHEN NEW.kind = 'image' THEN substr(NEW.key, length('document-images/' || NEW.account_id || '/' || NEW.item_id || '/') + 1) END,
    NEW.kind, NEW.state, NEW.expires_at);
END;
--> statement-breakpoint
CREATE TRIGGER file_objects_workspace_update AFTER UPDATE OF state, expires_at ON file_objects
WHEN NEW.kind <> 'project-chat-image'
BEGIN
  UPDATE workspace_file_objects SET state = NEW.state, expires_at = NEW.expires_at
  WHERE key = NEW.key AND workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = NEW.account_id);
END;
--> statement-breakpoint
CREATE TRIGGER file_objects_workspace_delete AFTER DELETE ON file_objects
WHEN OLD.kind <> 'project-chat-image'
BEGIN
  DELETE FROM workspace_file_objects WHERE key = OLD.key
    AND workspace_id = (SELECT workspace_id FROM account_initial_workspaces WHERE account_id = OLD.account_id);
END;
--> statement-breakpoint
CREATE TRIGGER delete_initial_workspace_file_objects BEFORE DELETE ON teams
WHEN EXISTS (SELECT 1 FROM account_initial_workspaces WHERE workspace_id = OLD.id)
BEGIN
  DELETE FROM workspace_file_objects WHERE workspace_id = OLD.id;
END;
--> statement-breakpoint
CREATE TRIGGER workspace_links_item_insert AFTER INSERT ON workspace_links
WHEN NOT EXISTS (SELECT 1 FROM account_initial_workspaces WHERE workspace_id = NEW.workspace_id)
  AND length(CAST(NEW.id AS BLOB)) = 36
  AND NEW.id GLOB '????????-????-4???-[89aAbB]???-????????????'
  AND length(replace(NEW.id, '-', '')) = 32
  AND replace(NEW.id, '-', '') NOT GLOB '*[^0-9a-fA-F]*'
BEGIN
  SELECT RAISE(ABORT, 'Link item ID is in use')
  WHERE EXISTS (SELECT 1 FROM workspace_items WHERE workspace_id = NEW.workspace_id AND id = NEW.id);
  INSERT INTO workspace_items (workspace_id, id, kind, title, revision, created_at, updated_at)
  VALUES (NEW.workspace_id, NEW.id, 'link',
    CASE WHEN (NEW.url LIKE 'http://_%/' OR NEW.url LIKE 'https://_%/')
      AND substr(NEW.url, instr(NEW.url, '://') + 3) NOT GLOB '*[/?#\ ]?*'
    THEN substr(NEW.url, 1, length(NEW.url) - 1) ELSE NEW.url END,
    lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) ||
    '-' || substr('89ab', (random() & 3) + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
    NEW.saved_at, NEW.saved_at);
END;
--> statement-breakpoint
CREATE TRIGGER workspace_links_identity BEFORE UPDATE OF workspace_id, id ON workspace_links
WHEN NEW.workspace_id IS NOT OLD.workspace_id OR NEW.id IS NOT OLD.id
BEGIN
  SELECT RAISE(ABORT, 'Cannot change link identity');
END;
--> statement-breakpoint
CREATE TRIGGER workspace_links_item_update AFTER UPDATE OF url, saved_at ON workspace_links
WHEN NOT EXISTS (SELECT 1 FROM account_initial_workspaces WHERE workspace_id = NEW.workspace_id)
  AND (NEW.url IS NOT OLD.url OR NEW.saved_at IS NOT OLD.saved_at)
BEGIN
  UPDATE workspace_items SET title = CASE WHEN (NEW.url LIKE 'http://_%/' OR NEW.url LIKE 'https://_%/')
      AND substr(NEW.url, instr(NEW.url, '://') + 3) NOT GLOB '*[/?#\ ]?*'
    THEN substr(NEW.url, 1, length(NEW.url) - 1) ELSE NEW.url END,
    revision = lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) ||
    '-' || substr('89ab', (random() & 3) + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
    created_at = NEW.saved_at,
    updated_at = max(updated_at + 1, NEW.saved_at, CAST(unixepoch('subsec') * 1000 AS INTEGER))
  WHERE workspace_id = NEW.workspace_id AND id = NEW.id AND kind = 'link';
END;
--> statement-breakpoint
CREATE TRIGGER workspace_links_item_delete AFTER DELETE ON workspace_links
WHEN NOT EXISTS (SELECT 1 FROM account_initial_workspaces WHERE workspace_id = OLD.workspace_id)
BEGIN
  DELETE FROM workspace_items WHERE workspace_id = OLD.workspace_id AND id = OLD.id AND kind = 'link';
END;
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
    )
)
BEGIN
  SELECT RAISE(ABORT, 'Account owns a shared or populated workspace');
END;
