import type { D1Database, R2Bucket } from "@cloudflare/workers-types";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import { chatHistoryInvalidated } from "../chat-contract.ts";
import { defaultMailboxId } from "../mail-settings-contract.ts";
import {
  itemSourcesChanged,
  type NotifyItemChange,
} from "../workspace-change-contract.ts";
import type { AccountObjectBucket } from "./account-object-writes.ts";
import { ownerId } from "./auth.ts";
import { workspaceSocketName } from "./workspace-events.ts";

type DeletionEnv = Pick<
  WorkerEnv,
  | "DB"
  | "FILE_UPLOADS"
  | "VAULT_FILES"
  | "PROFILE_PHOTOS"
  | "INBOX_MESSAGES"
  | "SENT_MESSAGES"
  | "INBOX_UPDATES"
  | "FILES_INDEX"
  | "SAVED_LINKS"
  | "TASKS_REPLICA"
>;

type Deletion = {
  chatRecipients: string;
  mailboxes: string;
  mailboxSockets: string;
};

// The owner is the only account that can provision mailboxes. Also handle
// older or imported member-owned mailboxes, keeping grants on shared ones.
const privateMailboxes = `SELECT b.id FROM mailboxes b WHERE b.owner_account_id = ?1
  AND NOT EXISTS (SELECT 1 FROM mailbox_grants g WHERE g.mailbox_id = b.id
    AND g.account_id <> ?1 AND g.can_read = 1)`;

const ownedEmails = `SELECT value FROM oneapp_auth_identifiers
  WHERE subject_id = ?1 AND namespace = 'email'`;

const workspaceDeletionBlocked = "Account owns a shared or populated workspace";

const beginDeletion = (db: D1Database, account: string) => {
  const sql = (statement: string) => db.prepare(statement).bind(account);
  const remove = (table: string, filter: string) =>
    sql(`DELETE FROM ${table} WHERE ${filter}`);
  return db.batch<{ ownerId: string }>([
    sql(`INSERT INTO account_deletions (account_id, email, chat_recipients, mailboxes, mailbox_sockets)
      SELECT id,
        (SELECT value FROM oneapp_auth_identifiers WHERE subject_id = ?1
          AND namespace = 'email' AND active = 1 ORDER BY value LIMIT 1),
        (SELECT json_group_array(DISTINCT m.account_id) FROM chat_conversation_members m
          WHERE m.account_id <> ?1 AND m.conversation_id IN (
            SELECT conversation_id FROM chat_conversation_members WHERE account_id = ?1
            UNION SELECT conversation_id FROM chat_messages WHERE author_id = ?1
          )),
        (SELECT json_group_array(id) FROM (${privateMailboxes})),
        (SELECT json_group_array(mailbox_id) FROM mailbox_grants WHERE account_id = ?1)
      FROM accounts WHERE id = ?1 ON CONFLICT DO NOTHING`),
    sql(`INSERT OR IGNORE INTO account_deletion_objects (account_id, bucket, key)
      SELECT ?1, 'vault', a.id FROM personal_vault_attachments a
        JOIN personal_vault_logins i ON i.id = a.item_id
        JOIN personal_vaults v ON v.id = i.vault_id WHERE v.owner_id = ?1
      UNION ALL SELECT ?1, 'vault', id FROM personal_vault_attachment_cleanup WHERE owner_id = ?1
      UNION ALL SELECT ?1, 'photo', photo FROM people
        WHERE (account_id = ?1 OR directory_owner_id = ?1) AND photo IS NOT NULL
      UNION ALL SELECT ?1, 'photo', photo FROM contact_deletions
        WHERE directory_owner_id = ?1 AND photo IS NOT NULL`),
    sql(`INSERT OR IGNORE INTO account_deletion_objects (account_id, bucket, key)
      WITH private_workspace AS (
        SELECT m.workspace_id FROM account_initial_workspaces m
        JOIN teams t ON t.id = m.workspace_id AND t.owner_id = m.account_id
        WHERE m.account_id = ?1
      ), file_keys(key) AS (
        SELECT key FROM file_objects WHERE account_id = ?1
        UNION ALL SELECT upload_key FROM workspace_files JOIN private_workspace USING (workspace_id)
        UNION ALL SELECT document_key FROM workspace_files JOIN private_workspace USING (workspace_id)
        UNION ALL SELECT key FROM workspace_file_objects JOIN private_workspace USING (workspace_id)
        UNION ALL SELECT object_key FROM workspace_task_attachments JOIN private_workspace USING (workspace_id)
        UNION ALL SELECT object_key FROM workspace_task_attachment_drafts JOIN private_workspace USING (workspace_id)
        UNION ALL SELECT object_key FROM workspace_deleted_task_attachments JOIN private_workspace USING (workspace_id)
      )
      SELECT ?1, 'file', key FROM file_keys WHERE key IS NOT NULL
      UNION ALL SELECT ?1, bucket, key FROM account_object_writes WHERE account_id = ?1`),

    // The deletion manifest trigger checks owned workspaces before cleanup.
    sql(`DELETE FROM team_memberships WHERE account_id = ?1
      RETURNING (SELECT owner_id FROM teams WHERE id = team_memberships.team_id) AS ownerId`),
    remove("teams", "owner_id = ?1"),
    sql(`UPDATE chat_channels SET owner_id = COALESCE((
      SELECT m.account_id FROM chat_channel_memberships m JOIN accounts a ON a.id = m.account_id
      WHERE m.channel_id = chat_channels.id AND m.account_id <> ?1
      ORDER BY a.active DESC, m.account_id LIMIT 1
    ), ?1) WHERE owner_id = ?1`),
    remove("chat_channel_memberships", "account_id = ?1"),
    remove("chat_channels", "owner_id = ?1"),
    remove(
      "chat_conversations",
      "participant_one_id = ?1 OR participant_two_id = ?1",
    ),
    remove("chat_messages", "author_id = ?1"),

    remove(
      "push_subscriptions",
      `account_id = ?1 OR mailbox_id IN (${privateMailboxes})`,
    ),
    remove("mail_conversations", "account_id = ?1"),
    // Regular mailbox access is still determined by the existing grant.
    sql(`UPDATE mailboxes SET owner_account_id = (
      SELECT g.account_id FROM mailbox_grants g JOIN accounts a ON a.id = g.account_id
      WHERE g.mailbox_id = mailboxes.id AND g.account_id <> ?1 AND g.can_read = 1
      ORDER BY g.can_manage DESC, a.active DESC, g.account_id LIMIT 1
    ) WHERE owner_account_id = ?1 AND id NOT IN (${privateMailboxes})`),
    ...[
      "mail_domain_routes",
      "mail_inbound_routes",
      "mailbox_addresses",
      "mail_import_completions",
      "mail_import_runs",
      "mail_imports",
      "mail_index_keys",
      "mail_index_scans",
      "mail_push_outbox",
      "mail_send_requests",
      "mail_sender_avatars",
      "mail_sender_rules",
      "mail_index_messages",
    ].map((table) =>
      remove(
        table,
        "mailbox_id IN (SELECT id FROM mailboxes WHERE owner_account_id = ?1)",
      ),
    ),
    remove("mailboxes", "owner_account_id = ?1"),

    remove(
      "account_invitations",
      `account_id = ?1 OR email IN (${ownedEmails})`,
    ),
    remove(
      "oneapp_auth_proofs",
      `json_extract(binding, '$.revision.subjectId') = ?1
      OR (json_extract(binding, '$.identifier.namespace') = 'email'
        AND json_extract(binding, '$.identifier.value') IN (${ownedEmails}))`,
    ),
    ...[
      "account_email_changes",
      "oneapp_auth_sessions",
      "oneapp_auth_pending",
      "oneapp_auth_emailCredentials",
      "oneapp_auth_identifiers",
      "oneapp_auth_passwords",
      "oneapp_auth_credentials",
    ].map((table) => remove(table, "subject_id = ?1")),
    remove("yielded_oauth_server", "json_extract(payload, '$.subjectId') = ?1"),
    ...[
      "cli_logins",
      "cli_tokens",
      "extension_tokens",
      "links",
      "link_changes",
    ].map((table) => remove(table, "owner_id = ?1")),
    remove("contact_deletions", "directory_owner_id = ?1"),
    remove("people", "account_id = ?1 OR directory_owner_id = ?1"),
    remove("task_attachment_drafts", "account_id = ?1"),
    remove("file_objects", "account_id = ?1"),

    // Account cascades cover Vault and device credentials, Calendar and
    // reminders, Items (files, tasks, projects, views, runs and attachments),
    // tags, replica outboxes, and per-reader mail state and grants.
    remove("accounts", "id = ?1"),
    // The cascades just queued deletions for these objects. The manifest and
    // account-scoped prefixes now own the work.
    remove("deleted_task_attachments", "account_id = ?1"),
    remove(
      "personal_vault_attachment_cleanup",
      `owner_id = ?1 OR id IN (
      SELECT key FROM account_deletion_objects WHERE account_id = ?1 AND bucket = 'vault'
    )`,
    ),
  ]);
};

// A physical key can retain an old account prefix. Only sweep keys that no
// surviving workspace references, including its staged and cleanup records.
const unreferencedFileKeys = async (db: D1Database, keys: string[]) => {
  const { results } = await db
    .prepare(
      `SELECT value AS key FROM json_each(?)
     WHERE NOT EXISTS (SELECT 1 FROM workspace_files WHERE upload_key = value OR document_key = value)
       AND NOT EXISTS (SELECT 1 FROM workspace_file_objects WHERE key = value)
       AND NOT EXISTS (SELECT 1 FROM workspace_task_attachments WHERE object_key = value)
       AND NOT EXISTS (SELECT 1 FROM workspace_task_attachment_drafts WHERE object_key = value)
       AND NOT EXISTS (SELECT 1 FROM workspace_deleted_task_attachments WHERE object_key = value)`,
    )
    .bind(JSON.stringify(keys))
    .all<{ key: string }>();
  return results.map(({ key }) => key);
};

const removePrefix = async (
  bucket: R2Bucket,
  prefix: string,
  filter?: (keys: string[]) => Promise<string[]>,
) => {
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, cursor, limit: 256 });
    const keys = page.objects.map(({ key }) => key);
    const removable = filter && keys.length ? await filter(keys) : keys;
    if (removable.length) await bucket.delete(removable);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
};

export const deleteAccount = async (
  env: DeletionEnv,
  account: string,
  notify?: NotifyItemChange,
) => {
  if (account === ownerId) throw new Error("Cannot delete the instance owner");
  const db: D1Database = env.DB;
  const readDeletion = () =>
    db
      .prepare(
        `SELECT chat_recipients AS chatRecipients, mailboxes, mailbox_sockets AS mailboxSockets
     FROM account_deletions WHERE account_id = ?`,
      )
      .bind(account)
      .first<Deletion>();
  let deletion = await readDeletion();
  if (!deletion) {
    try {
      const [, , , memberships] = await beginDeletion(db, account);
      for (const owner of new Set(
        memberships?.results.map(({ ownerId }) => ownerId),
      ))
        if (typeof owner === "string" && owner !== account)
          notify?.(owner, itemSourcesChanged);
    } catch (error) {
      if (String(error).includes(workspaceDeletionBlocked))
        return "workspace-conflict";
      throw error;
    }
    deletion = await readDeletion();
    if (!deletion) return;
  }

  const sockets = new Set<string>([
    workspaceSocketName(account),
    ...(JSON.parse(deletion.mailboxSockets) as string[]),
  ]);
  for (const name of sockets)
    await env.INBOX_UPDATES.getByName(name).disconnectAccount(account);
  for (const recipient of JSON.parse(deletion.chatRecipients) as string[])
    await env.INBOX_UPDATES.getByName(workspaceSocketName(recipient)).publish(
      chatHistoryInvalidated,
      recipient,
    );

  const pending = await db
    .prepare(
      "SELECT 1 FROM account_object_writes WHERE account_id = ? AND expires_at > ? LIMIT 1",
    )
    .bind(account, Date.now())
    .first();
  if (pending) throw new Error("Account object writes are finishing");

  const buckets = {
    file: env.FILE_UPLOADS,
    vault: env.VAULT_FILES,
    photo: env.PROFILE_PHOTOS,
  };
  for (;;) {
    const { results } = await db
      .prepare(
        "SELECT bucket, key FROM account_deletion_objects WHERE account_id = ? ORDER BY bucket, key LIMIT 256",
      )
      .bind(account)
      .all<{ bucket: AccountObjectBucket; key: string }>();
    if (!results.length) break;
    for (const kind of Object.keys(buckets) as AccountObjectBucket[]) {
      const keys = results
        .filter(({ bucket }) => bucket === kind)
        .map(({ key }) => key);
      if (keys.length) {
        const removable =
          kind === "file" ? await unreferencedFileKeys(db, keys) : keys;
        if (removable.length) await buckets[kind].delete(removable);
        await db
          .prepare(
            `DELETE FROM account_deletion_objects WHERE account_id = ? AND bucket = ?
           AND key IN (SELECT value FROM json_each(?))`,
          )
          .bind(account, kind, JSON.stringify(keys))
          .run();
      }
    }
  }
  for (const prefix of [
    "",
    "documents/",
    "document-images/",
    "task-attachments/",
  ])
    await removePrefix(env.FILE_UPLOADS, `${prefix}${account}/`, (keys) =>
      unreferencedFileKeys(db, keys),
    );
  for (const mailbox of JSON.parse(deletion.mailboxes) as string[]) {
    if (mailbox === defaultMailboxId)
      throw new Error("Cannot delete the default mailbox");
    for (const bucket of [env.INBOX_MESSAGES, env.SENT_MESSAGES])
      await removePrefix(bucket, `mailboxes/${mailbox}/`);
  }
  // Historical Links had one generation. Files and Tasks each had two.
  await env.SAVED_LINKS.getByName(account).eraseAccount();
  for (const binding of [env.FILES_INDEX, env.TASKS_REPLICA])
    for (const name of [account, `${account}:1`])
      await binding.getByName(name).eraseAccount();

  await db.batch([
    db
      .prepare("DELETE FROM account_object_writes WHERE account_id = ?")
      .bind(account),
    db
      .prepare("DELETE FROM account_deletions WHERE account_id = ?")
      .bind(account),
  ]);
};
