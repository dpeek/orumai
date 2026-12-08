import {
  mailboxSql,
  mailScopeSql,
  scopedMailboxAccess,
  type MailDatabase,
} from "./mailbox.ts";
import type { R2Bucket } from "@cloudflare/workers-types";
import { removeIndexedMail } from "./mail-index.ts";
import type { DeletedMailCursor, MailFolder } from "../inbox-contract.ts";

export const mailRetentionMs = 30 * 24 * 60 * 60 * 1000;
const purgeBatchSize = 100;
type TrashedMessage = { id: string; folder: MailFolder };
type Store = {
  DB: MailDatabase;
  INBOX_MESSAGES: R2Bucket;
  SENT_MESSAGES: R2Bucket;
};

export const hiddenMail = async (db: MailDatabase, id: string) =>
  Boolean(
    await db
      .prepare(
        `SELECT id FROM mail_index_messages WHERE mailbox_id = ${mailboxSql(db)} AND id = ? AND deleted <> 0`,
      )
      .bind(id)
      .first(),
  );

export const recoverableMail = async (db: MailDatabase, id: string) =>
  Boolean(
    await db
      .prepare(
        `SELECT id FROM mail_index_messages WHERE mailbox_id = ${mailboxSql(db)} AND id = ? AND deleted = 1 AND deleted_at > ?`,
      )
      .bind(id, Date.now() - mailRetentionMs)
      .first(),
  );

export const visibleMail = async <T extends { id: string }>(
  db: MailDatabase,
  messages: readonly T[],
) => {
  if (!messages.length) return [];
  const { results } = await db
    .prepare(
      `SELECT id FROM mail_index_messages WHERE mailbox_id = ${mailboxSql(db)} AND deleted <> 0 AND id IN (SELECT value FROM json_each(?))`,
    )
    .bind(JSON.stringify(messages.map(({ id }) => id)))
    .all<{ id: string }>();
  const hidden = new Set(results.map(({ id }) => id));
  return messages.filter(({ id }) => !hidden.has(id));
};

export const trashMail = (db: MailDatabase, id: string, now = Date.now()) =>
  db
    .prepare(
      `UPDATE mail_index_messages SET deleted = 1, deleted_at = ?, trash_batch = NULL WHERE mailbox_id = ${mailboxSql(db)} AND id = ? AND deleted = 0 AND ${scopedMailboxAccess(db, mailboxSql(db), "manage")}`,
    )
    .bind(now, id)
    .run();

export const restoreMail = async (
  db: MailDatabase,
  id: string,
  now = Date.now(),
) => {
  const result = await db
    .prepare(
      `UPDATE mail_index_messages SET deleted = 0, deleted_at = NULL, trash_batch = NULL WHERE mailbox_id = ${mailboxSql(db)} AND id = ? AND deleted = 1 AND deleted_at > ? AND ${scopedMailboxAccess(db, mailboxSql(db), "manage")} RETURNING id`,
    )
    .bind(id, now - mailRetentionMs)
    .first();
  return Boolean(result);
};

export const trashConversation = async (db: MailDatabase, id: string) => {
  const mailbox = mailboxSql(db);
  const batchId = crypto.randomUUID();
  const { results } = await db
    .prepare(
      `UPDATE mail_index_messages SET deleted = 1, deleted_at = ?, trash_batch = ?
       WHERE mailbox_id = ${mailbox} AND deleted = 0 AND ${scopedMailboxAccess(db, mailbox, "manage")} AND thread_id = (
         SELECT thread_id FROM mail_index_messages WHERE mailbox_id = ${mailbox} AND id = ?
       ) RETURNING id`,
    )
    .bind(Date.now(), batchId, id)
    .all<{ id: string }>();
  return { batchId, ids: results.map(({ id }) => id) };
};

export const restoreTrashBatch = async (db: MailDatabase, batchId: string) => {
  const { results } = await db
    .prepare(
      `UPDATE mail_index_messages SET deleted = 0, deleted_at = NULL, trash_batch = NULL
       WHERE mailbox_id = ${mailboxSql(db)} AND trash_batch = ? AND deleted = 1 AND deleted_at > ?
         AND ${scopedMailboxAccess(db, mailboxSql(db), "manage")}
       RETURNING id`,
    )
    .bind(batchId, Date.now() - mailRetentionMs)
    .all<{ id: string }>();
  return { ids: results.map(({ id }) => id) };
};

export const listTrash = async (
  db: MailDatabase,
  cursor?: typeof DeletedMailCursor.Type,
  ids?: readonly string[],
) => {
  const { results } = await db
    .prepare(
      `SELECT id, folder, sender AS "from", subject, deleted_at AS deletedAt, trash_batch AS trashBatch FROM mail_index_messages
    WHERE mailbox_id IN ${mailScopeSql(db, ids)} AND deleted = 1 AND deleted_at > ? AND (deleted_at, id) < (?, ?)
    ORDER BY deleted_at DESC, id DESC LIMIT 101`,
    )
    .bind(
      Date.now() - mailRetentionMs,
      cursor?.deletedAt ?? Date.now() + 1,
      cursor?.id ?? "",
    )
    .all<{
      id: string;
      folder: MailFolder;
      from: string;
      subject: string;
      deletedAt: number;
      trashBatch: string | null;
    }>();
  const messages = results.slice(0, 100);
  const last = messages.at(-1);
  return {
    messages,
    cursor:
      results.length > 100 && last
        ? JSON.stringify({ id: last.id, deletedAt: last.deletedAt })
        : null,
  };
};

const messageBucket = (env: Store, folder: MailFolder) =>
  folder === "sent" ? env.SENT_MESSAGES : env.INBOX_MESSAGES;

const purgeMail = async (env: Store, messages: TrashedMessage[]) => {
  await Promise.all(
    (["inbox", "sent"] as const).map(async (folder) => {
      const ids = messages
        .filter((message) => message.folder === folder)
        .map(({ id }) => id);
      if (!ids.length) return;
      // Attachments are embedded in these R2 objects.
      await messageBucket(env, folder).delete(ids);
    }),
  );
  await removeIndexedMail(env.DB, messages);
};

export const collectMailTrash = async (env: Store, now = Date.now()) => {
  // Claim expired rows atomically. Restore cannot race an R2 deletion; failed
  // object deletions retain their claim and are retried on the next cron run.
  const { results } = await env.DB.prepare(
    `UPDATE mail_index_messages SET deleted = 2
    WHERE mailbox_id = ${mailboxSql(env.DB)} AND id IN (SELECT id FROM mail_index_messages WHERE mailbox_id = ${mailboxSql(env.DB)} AND
      ((deleted = 1 AND deleted_at <= ?) OR deleted = 2) LIMIT ?)
    RETURNING id, folder`,
  )
    .bind(now - mailRetentionMs, purgeBatchSize)
    .all<TrashedMessage>();
  let failures = 0;
  for (const message of results) {
    try {
      await messageBucket(env, message.folder).delete(message.id);
      await removeIndexedMail(env.DB, [message]);
    } catch {
      failures++;
    }
  }
  if (failures)
    throw new Error(
      `Could not permanently delete ${failures} expired messages; cleanup will retry.`,
    );
};

export const emptyMailTrash = async (env: Store) => {
  const mailbox = mailboxSql(env.DB);
  // Claim the whole Trash before touching R2. Rows that were already purged
  // have no deleted_at. Restore only operates on rows that are still in Trash.
  await env.DB.prepare(
    `UPDATE mail_index_messages SET deleted = 2
     WHERE mailbox_id = ${mailbox} AND deleted = 1 AND deleted_at IS NOT NULL
       AND ${scopedMailboxAccess(env.DB, mailbox, "manage")}`,
  ).run();
  for (;;) {
    const { results } = await env.DB.prepare(
      `SELECT id, folder FROM mail_index_messages
       WHERE mailbox_id = ${mailbox} AND deleted = 2 LIMIT ?`,
    )
      .bind(purgeBatchSize)
      .all<TrashedMessage>();
    if (!results.length) return;
    await purgeMail(env, results);
  }
};
