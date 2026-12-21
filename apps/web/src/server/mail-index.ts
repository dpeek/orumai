import {
  mailDatabase,
  mailboxSql,
  mailScopeSql,
  mailboxAccess,
  scopedMailboxAccess,
  type MailDatabase,
} from "./mailbox.ts";
import type { D1Database, R2Bucket, R2Object } from "@cloudflare/workers-types";
import { Schema } from "effect";
import {
  InboxMessageId,
  isInboxView,
  MailMessageId,
  MailPeople,
  type ConversationMessage,
  type MailFilters,
  type MailFolder,
  type MailPerson,
  type MailboxView,
  type SenderRule,
} from "../inbox-contract.ts";
import { conversationPeople, conversationSubject } from "../inbox-display.ts";
import { instanceOwnerId } from "../auth-contract.ts";
import { normalizePersonEmail, PersonEmail } from "../people-contract.ts";
import {
  applySenderAppearance,
  senderAppearanceRules,
  withSenderAppearances,
} from "./mail-sender-appearance.ts";
import {
  type ContactFilters,
  contactFilterQuery,
  hasEmptyContactFilter,
  matchesContactFilters,
  resolveContactFilters,
} from "./mail-conversation-filters.ts";
import { mailPeople } from "./mail-people.ts";
import { indexMailBodyStatements, mailBodyExcerpt } from "./mail-body-index.ts";
import { titleWordsSql } from "./search-sql.ts";
import { enqueueMailPush, pushLifetimeMs } from "./push-store.ts";
import {
  indexConversationItem,
  mergeConversationItems,
  removeConversationItems,
} from "./mail-conversation-items.ts";

export type IndexedMail = ConversationMessage & {
  messageIds: readonly string[];
  originalId?: string;
  listMail?: boolean;
  initialArchived?: boolean;
  envelopeRecipient?: string;
  notifyIncoming?: boolean;
  bodyText?: string;
};

export const isMailingList = (listId: string | null | undefined) =>
  listId?.match(/<([^<>\s]+)>/u)?.[1]?.includes(".") ?? false;

const indexedSender = (alias: "m" | "incoming") =>
  `lower(trim(coalesce(json_extract(${alias}.people, '$.sender.address'), ${alias}.sender)))`;
const senderPriority = (alias: "m" | "incoming") =>
  `SELECT priority FROM mail_sender_rules WHERE mailbox_id = ${alias}.mailbox_id AND address = ${indexedSender(alias)}`;
const classifiedPriority = (alias: "m" | "incoming") =>
  `coalesce((${senderPriority(alias)}), CASE WHEN EXISTS (
    SELECT 1 FROM person_addresses a JOIN people p ON p.id = a.person_id
    WHERE a.email = ${indexedSender(alias)} AND p.kind = 'person'
      AND a.owner_account_id = '${instanceOwnerId}'
      AND (p.directory_owner_id = '${instanceOwnerId}' OR p.account_id = '${instanceOwnerId}')
  ) THEN 'signal' ELSE 'noise' END)`;
const isPersonEmail = Schema.is(PersonEmail);
const senderRule = (
  address: string | null | undefined,
  priority: "signal" | "noise" | null | undefined,
): typeof SenderRule.Type | undefined =>
  isPersonEmail(address)
    ? { address, priority: priority ?? "automatic" }
    : undefined;

const localIdentity = (id: string) => `mail:${id}`;
const hashMessageId = async (id: string) => {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(id),
  );
  return `rfc:${new Uint8Array(bytes).toHex()}`;
};

export const indexMailStatements = async (
  db: MailDatabase,
  mail: IndexedMail,
  reopensArchive = false,
) => {
  const scope = mailboxSql(db);
  const matchingThreads = `SELECT thread_id FROM mail_index_keys WHERE mailbox_id = ${scope} AND identity IN (SELECT value FROM json_each(?1))`;
  // Keep an existing item if a message also matches a thread with only
  // tombstones. Otherwise use the same deterministic thread ordering.
  const threadsToMerge = `WITH matched AS MATERIALIZED (${matchingThreads}), target(thread_id) AS MATERIALIZED (
    SELECT coalesce(min(c.thread_id), min(m.thread_id)) FROM matched m
    LEFT JOIN mail_conversations c ON c.mailbox_id = ${scope} AND c.thread_id = m.thread_id
  )`;
  const {
    id,
    folder,
    from,
    to,
    subject,
    timestamp,
    messageIds,
    originalId,
    unread,
    people,
    listMail,
  } = mail;
  const aliases = JSON.stringify([
    localIdentity(id),
    ...(originalId ? [localIdentity(originalId)] : []),
    ...(await Promise.all(messageIds.map(hashMessageId))),
  ]);
  // D1 batches run atomically. Moving memberships also moves private pairs
  // before the tag merge and losing item deletion below.
  return [
    db
      .prepare(
        `
      ${threadsToMerge}
      INSERT OR IGNORE INTO mail_index_keys (mailbox_id, identity, thread_id)
      SELECT ${scope}, value, coalesce((SELECT thread_id FROM target), ?2) FROM json_each(?1)
    `,
      )
      .bind(aliases, id),
    db
      .prepare(
        `
      ${threadsToMerge}
      UPDATE mail_index_messages SET thread_id = (SELECT * FROM target)
      WHERE mailbox_id = ${mailboxSql(db)} AND thread_id IN matched AND thread_id <> (SELECT * FROM target)
    `,
      )
      .bind(aliases),
    ...mergeConversationItems(db, threadsToMerge, aliases),
    db
      .prepare(
        `
      ${threadsToMerge}
      UPDATE mail_index_keys SET thread_id = (SELECT * FROM target)
      WHERE mailbox_id = ${mailboxSql(db)} AND thread_id IN matched AND thread_id <> (SELECT * FROM target)
    `,
      )
      .bind(aliases),
    db
      .prepare(
        `
      INSERT INTO mail_index_messages (mailbox_id, envelope_recipient, id, thread_id, folder, sender, recipient, subject, timestamp, unread, people, archived, list_mail)
      VALUES (${mailboxSql(db)}, ?13, ?1, (SELECT thread_id FROM mail_index_keys WHERE mailbox_id = ${mailboxSql(db)} AND identity = ?2), ?3, ?4, ?5, ?6, ?7, ?8, ?9,
        CASE WHEN ?3 = 'inbox' AND ?12 IS NOT NULL THEN ?12
        WHEN ?3 = 'inbox' AND ?10 = 0 THEN coalesce((
          SELECT CASE WHEN (timestamp, id) > (?7, ?1) THEN archived ELSE 0 END
          FROM mail_index_messages
          WHERE mailbox_id = ${mailboxSql(db)} AND thread_id = (SELECT thread_id FROM mail_index_keys WHERE mailbox_id = ${mailboxSql(db)} AND identity = ?2)
            AND folder = 'inbox' AND deleted = 0
          ORDER BY timestamp DESC, id DESC LIMIT 1
        ), 0) ELSE 0 END, ?11
      )
      ON CONFLICT(mailbox_id, id) DO UPDATE SET
        people = coalesce(mail_index_messages.people, excluded.people),
        list_mail = coalesce(mail_index_messages.list_mail, excluded.list_mail)
      WHERE mail_index_messages.deleted = 0 AND (
        (mail_index_messages.people IS NULL AND excluded.people IS NOT NULL) OR
        (mail_index_messages.list_mail IS NULL AND excluded.list_mail IS NOT NULL)
      )
    `,
      )
      .bind(
        id,
        localIdentity(id),
        folder,
        from,
        to,
        subject,
        timestamp,
        folder === "inbox" && unread ? 1 : 0,
        people ? JSON.stringify(people) : null,
        reopensArchive ? 1 : 0,
        listMail === undefined ? null : Number(listMail),
        mail.initialArchived === undefined
          ? null
          : Number(mail.initialArchived),
        mail.envelopeRecipient ?? null,
      ),
    ...indexConversationItem(db, id),
    ...(mail.bodyText === undefined
      ? []
      : indexMailBodyStatements(db, id, mail.bodyText)),
    // Incoming mail and merges with an active conversation reopen the whole
    // thread. Keep that state even if the new incoming message is later deleted.
    db
      .prepare(
        `
      UPDATE mail_index_messages AS member SET archived = 0
      WHERE mailbox_id = ${mailboxSql(db)} AND thread_id = (SELECT thread_id FROM mail_index_keys WHERE mailbox_id = ${mailboxSql(db)} AND identity = ?)
        AND folder = 'inbox' AND deleted = 0 AND archived = 1
        AND EXISTS (
          SELECT 1 FROM mail_index_messages active
          WHERE active.mailbox_id = member.mailbox_id AND active.thread_id = member.thread_id AND active.folder = 'inbox'
            AND active.deleted = 0 AND active.archived = 0
        )
    `,
      )
      .bind(localIdentity(id)),
    ...(mail.notifyIncoming && folder === "inbox"
      ? [enqueueMailPush(db, id, timestamp)]
      : []),
  ];
};

export const indexMail = async (
  db: MailDatabase,
  mail: IndexedMail,
  options?: { reopensArchive: boolean },
) => {
  await db.batch(await indexMailStatements(db, mail, options?.reopensArchive));
};

export const removeIndexedMail = async (
  db: MailDatabase,
  messages: readonly { folder: MailFolder; id: string }[],
) => {
  const mailbox = mailboxSql(db);
  const ids = JSON.stringify(messages.map(({ id }) => id));
  // Retain the opaque ID to prevent an in-flight R2 scan from recreating this row.
  await db.batch([
    db
      .prepare(
        `DELETE FROM mail_body_text
         WHERE mailbox_id = ${mailbox} AND message_id IN (SELECT value FROM json_each(?))`,
      )
      .bind(ids),
    db
      .prepare(
        `
      INSERT INTO mail_index_messages (mailbox_id, id, thread_id, folder, sender, recipient, subject, timestamp, deleted)
      SELECT ${mailbox}, value ->> 'id', value ->> 'id', value ->> 'folder', '', '', '', 0, 1
      FROM json_each(?) WHERE true
      ON CONFLICT(mailbox_id, id) DO UPDATE SET sender = '', recipient = '', envelope_recipient = NULL,
        subject = '', timestamp = 0, deleted = 1, deleted_at = NULL, trash_batch = NULL,
        unread = 0, archived = 0, people = NULL, list_mail = NULL, body_preview = NULL, body_indexed = 0
    `,
      )
      .bind(JSON.stringify(messages)),
    ...removeConversationItems(db, ids),
  ]);
};

const isInboxId = Schema.is(InboxMessageId);
const isMailId = Schema.is(MailMessageId);
const pageSize = 20;
const scanSize = 12;
const inboxIndexScan = "inbox:list-mail";
const sentIndexScan = "sent:people";

// Reader state starts independently of the owner's mutable unread flag.
const readerSql = (accountId: string) => `'${accountId.replaceAll("'", "''")}'`;
const unreadSql = (db: MailDatabase, alias: "m" | "member") =>
  db.readerAccount
    ? `CASE WHEN ${alias}.folder = 'inbox' THEN coalesce((
        SELECT status.unread FROM mail_reader_status status
        WHERE status.account_id = ${readerSql(db.readerAccount)}
          AND status.mailbox_id = ${alias}.mailbox_id AND status.message_id = ${alias}.id
      ), 1) ELSE 0 END`
    : `${alias}.unread`;

const inboxUnreadMessages = (db: MailDatabase) =>
  `m.folder = 'inbox' AND m.deleted = 0 AND ${unreadSql(db, "m")} = 1 AND m.archived = 0`;

const latestIncomingIdSql = (conversation: string) => `
  SELECT incoming.id FROM mail_index_messages incoming
  WHERE incoming.mailbox_id = ${conversation}.mailbox_id AND incoming.thread_id = ${conversation}.thread_id
    AND incoming.folder = 'inbox' AND incoming.deleted = 0
  ORDER BY incoming.timestamp DESC, incoming.id DESC LIMIT 1
`;

const unreadConversationMembers = (
  db: MailDatabase,
) => `FROM mail_index_messages member
  WHERE member.mailbox_id = m.mailbox_id AND member.thread_id = m.thread_id
    AND member.folder = 'inbox' AND member.deleted = 0 AND ${unreadSql(db, "member")} = 1`;

export const inboxVersionSql = (db: MailDatabase, scope: string) =>
  `coalesce((SELECT sum(version) FROM mail_changes WHERE mailbox_id IN ${scope}), 0)` +
  (db.readerAccount
    ? ` + coalesce((SELECT sum(revision) FROM mail_reader_status
         WHERE account_id = ${readerSql(db.readerAccount)} AND mailbox_id IN ${scope}), 0)`
    : "");

const unreadSummarySql = (db: MailDatabase, scope: string) => {
  const eligible = `FROM mail_index_messages m
    WHERE m.mailbox_id IN ${scope} AND ${inboxUnreadMessages(db)}
      AND ${scopedMailboxAccess(db, "m.mailbox_id")}`;
  const version = inboxVersionSql(db, scope);
  if (db.readerAccount)
    return `SELECT count(*) AS unreadCount, NULL AS signal, ${version} AS version ${eligible}`;
  return `
    SELECT coalesce(sum(threads.unreadCount), 0) AS unreadCount,
      coalesce(sum(threads.unreadCount) FILTER (WHERE ${classifiedPriority("m")} = 'signal'), 0) AS signal,
      ${version} AS version
    FROM (
      SELECT m.mailbox_id, m.thread_id, count(*) AS unreadCount
      ${eligible}
      GROUP BY m.mailbox_id, m.thread_id
    ) threads
    JOIN mail_index_messages m ON m.mailbox_id = threads.mailbox_id
      AND m.id = (${latestIncomingIdSql("threads")})
  `;
};

type UnreadSummaryRow = {
  unreadCount: number;
  signal: number | null;
  version: number;
};

const unreadSummary = ({ unreadCount, signal, version }: UnreadSummaryRow) => ({
  unreadCount,
  version,
  ...(signal === null
    ? {}
    : { unreadByPriority: { signal, noise: unreadCount - signal } }),
});

export const inboxUnread = async (
  db: MailDatabase,
  ids?: readonly string[],
) => {
  const row = await db
    .prepare(unreadSummarySql(db, mailScopeSql(db, ids)))
    .first<UnreadSummaryRow>();
  return unreadSummary(
    row ?? { unreadCount: 0, signal: db.readerAccount ? null : 0, version: 0 },
  );
};

export const inboxMessageUnread = async (db: MailDatabase, id: string) => {
  const row = await db
    .prepare(
      `
    SELECT ${unreadSql(db, "m")} AS unread FROM mail_index_messages m
    WHERE mailbox_id = ${mailboxSql(db)} AND id = ? AND folder = 'inbox' AND deleted = 0 AND ${scopedMailboxAccess(db)}
  `,
    )
    .bind(id)
    .first<{ unread: number }>();
  return row ? row.unread === 1 : null;
};

// Keep the write anchored to the mailbox and to the last incoming message
// the reader saw. Replies arriving after that message keep their unread state.
const readTarget = (db: MailDatabase, conversation: boolean) =>
  conversation
    ? `(thread_id, timestamp, id) IN (
         SELECT m.thread_id, m.timestamp, m.id FROM mail_index_messages m
         JOIN mail_index_messages anchor USING (mailbox_id, thread_id)
         WHERE anchor.mailbox_id = ${mailboxSql(db)} AND anchor.id = ?1
           AND anchor.folder = 'inbox' AND anchor.deleted = 0
           AND (m.timestamp, m.id) <= (anchor.timestamp, anchor.id)
       )`
    : "id = ?1";

const updateInboxUnread = (
  db: MailDatabase,
  id: string,
  unread: boolean,
  conversation = false,
) =>
  db
    .prepare(
      `
    UPDATE mail_index_messages SET unread = ?2
    WHERE mailbox_id = ${mailboxSql(db)} AND ${readTarget(db, conversation)} AND folder = 'inbox' AND deleted = 0 AND ${scopedMailboxAccess(db)} AND unread <> ?2
    RETURNING id
  `,
    )
    .bind(id, Number(unread));

export const setInboxUnread = async (
  db: MailDatabase,
  id: string,
  unread: boolean,
) => {
  const updated = await updateInboxUnread(db, id, unread).first();
  if (updated) return "changed";
  return (await inboxMessageUnread(db, id)) === null ? "missing" : "unchanged";
};

const updateReaderUnread = (
  db: MailDatabase,
  accountId: string,
  id: string,
  unread: boolean,
  conversation = false,
) =>
  db
    .prepare(
      `INSERT INTO mail_reader_status (account_id, mailbox_id, message_id, unread, revision)
     SELECT ?3, m.mailbox_id, m.id, ?2, 1 FROM mail_index_messages m
     WHERE m.mailbox_id = ${mailboxSql(db)} AND ${readTarget(db, conversation)} AND m.folder = 'inbox' AND m.deleted = 0
       AND ${mailboxAccess("m.mailbox_id", "?3")} AND ${unreadSql(db, "m")} <> ?2
     ON CONFLICT (mailbox_id, message_id, account_id)
     DO UPDATE SET unread = excluded.unread, revision = mail_reader_status.revision + 1
     RETURNING message_id`,
    )
    .bind(id, Number(unread), accountId);

export const setInboxUnreadStatus = async (
  db: MailDatabase,
  id: string,
  unread: boolean,
  ids?: readonly string[],
  conversation = false,
) => {
  const scope = mailboxSql(db);
  const view = mailScopeSql(db, ids);
  const status = db
    .prepare(
      `WITH incoming AS (
      SELECT id, ${unreadSql(db, "m")} AS unread FROM mail_index_messages m
      WHERE mailbox_id = ${scope} AND thread_id = (
        SELECT thread_id FROM mail_index_messages WHERE mailbox_id = ${scope} AND id = ?1
      ) AND folder = 'inbox' AND deleted = 0
      AND ${scopedMailboxAccess(db, "m.mailbox_id")}
      ORDER BY timestamp DESC, id DESC
    ), summary AS (${unreadSummarySql(db, view)})
    SELECT unread, (SELECT id FROM incoming LIMIT 1) AS latestIncomingId,
      (SELECT json_group_array(id) FROM incoming WHERE unread = 1) AS unreadIncomingIds,
      summary.*
    FROM incoming CROSS JOIN summary WHERE id = ?1`,
    )
    .bind(id);
  // Read the counts and the version in the same transaction as the write.
  const [updated, snapshot] = await db.batch<
    UnreadSummaryRow & {
      unread: number;
      latestIncomingId: string;
      unreadIncomingIds: string;
    }
  >([
    db.readerAccount
      ? updateReaderUnread(db, db.readerAccount, id, unread, conversation)
      : updateInboxUnread(db, id, unread, conversation),
    status,
  ]);
  const row = snapshot?.results[0];
  if (!row) return null;
  return {
    ...unreadSummary(row),
    latestIncomingId: row.latestIncomingId,
    unread: row.unread === 1,
    unreadIncomingIds: JSON.parse(row.unreadIncomingIds) as string[],
    changed: Boolean(updated?.results.length),
  };
};

export const setThreadArchived = async (
  db: MailDatabase,
  id: string,
  archived: boolean,
  { anchorId = id, requireLatest = false } = {},
) => {
  const mailbox = mailboxSql(db);
  const thread = requireLatest
    ? `SELECT thread_id FROM mail_index_messages WHERE mailbox_id = ${mailbox} AND id = ?1 AND folder = 'inbox' AND deleted = 0`
    : `SELECT thread_id FROM mail_index_keys WHERE mailbox_id = ${mailbox} AND identity = ?1`;
  const newestIncoming = `
    SELECT id, archived FROM mail_index_messages
    WHERE mailbox_id = ${mailbox} AND thread_id = (${thread})
      AND folder = 'inbox' AND deleted = 0
    ORDER BY timestamp DESC, id DESC LIMIT 1
  `;
  const anchor = requireLatest ? id : localIdentity(anchorId);
  const state = Number(archived);
  const canArchive = scopedMailboxAccess(db, mailbox, "manage");
  const update = db
    .prepare(
      `
    UPDATE mail_index_messages SET archived = ?2
    WHERE mailbox_id = ${mailbox} AND thread_id = (${thread})
      AND folder = 'inbox' AND deleted = 0 AND archived <> ?2
      AND ${canArchive}
      AND (${requireLatest ? "" : "?2 = 0 OR "}?3 = (SELECT id FROM (${newestIncoming})))
    RETURNING id, archived
  `,
    )
    .bind(anchor, state, id);
  const readCurrent = db
    .prepare(
      `SELECT current.id, current.archived, (${canArchive}) AS canArchive
       FROM (SELECT 1) LEFT JOIN (${newestIncoming}) current ON true`,
    )
    .bind(anchor);
  // Classify a no-op in the transaction that checked access and the latest reply.
  const [changed, newest] = await db.batch<{
    id: string | null;
    archived: number | null;
    canArchive: number;
  }>([update, readCurrent]);
  if (changed?.results.length) return "changed";
  const current = newest?.results[0];
  if (!current?.canArchive) return "forbidden";
  if (!current.id) return "missing";
  return (!requireLatest || current.id === id) && current.archived === state
    ? "unchanged"
    : "stale";
};

type ConversationView = Exclude<MailboxView, "sent">;

export const conversationCursor = (
  cursor: string | undefined,
  view: ConversationView,
) => {
  if (cursor === undefined) return { timestamp: null, id: "" };
  const [time, id, extra] = cursor.split("/");
  const timestamp = Number(time);
  return extra === undefined &&
    (view === "all" ? isMailId(id) : isInboxId(id)) &&
    /^\d+$/u.test(time ?? "") &&
    Number.isSafeInteger(timestamp)
    ? { timestamp, id }
    : null;
};

type IndexedThreadMember = Pick<
  ConversationMessage,
  "id" | "from" | "to" | "subject" | "timestamp" | "folder"
> & {
  people: string | null;
  unread: number;
};

const decodePeople = Schema.decodeUnknownOption(
  Schema.fromJsonString(MailPeople),
);

const withPeople = <
  Message extends { from: string; to: string; people: string | null },
>({
  people,
  ...message
}: Message) => {
  const decoded = decodePeople(people);
  return {
    ...message,
    people:
      decoded._tag === "Some"
        ? decoded.value
        : mailPeople(() => undefined, message.from, message.to),
  };
};

export const mailSearchPeopleColumns =
  'm.folder, m.sender AS "from", m.recipient AS "to", m.people';
export type MailSearchPeople = {
  folder: string | null;
  from: string | null;
  to: string | null;
  people: string | null;
};

export const mailSearchCorrespondent = ({
  folder,
  from,
  to,
  people,
}: MailSearchPeople) => {
  const message = withPeople({ from: from ?? "", to: to ?? "", people });
  const recipient =
    folder === "sent" && mailPeople(() => undefined, "", message.to).members[0];
  const person =
    folder === "sent"
      ? recipient &&
        (message.people.members.find(
          ({ address }) =>
            address.toLowerCase() === recipient.address.toLowerCase(),
        ) ??
          recipient)
      : message.people.sender;
  const correspondent =
    (person && (person.name.trim() || person.address)) ||
    (folder === "sent" ? message.to : message.from).trim();
  return correspondent ? { correspondent } : {};
};

type MailCursor = NonNullable<ReturnType<typeof conversationCursor>>;
type MailSearch = {
  view: Exclude<MailboxView, "trash">;
  status: MailFilters["status"];
  subjectWords: string[];
  bodyWords?: string[];
  participantEmail: string | null;
  contacts: ContactFilters;
  fromInclusive: number | null;
  toExclusive: number | null;
  cursor: MailCursor;
  limit: number;
};

const indexedMessageFields = (
  db: MailDatabase,
) => `m.id, m.folder, m.subject, m.timestamp,
  m.sender AS "from", m.recipient AS "to", m.people, ${unreadSql(db, "m")} AS unread`;
const presentMessage = <Message extends IndexedThreadMember>({
  unread,
  ...message
}: Message) => ({ ...withPeople(message), unread: unread === 1 });

const mailIndexReady = (mailbox: string) => `(
  SELECT count(*) FROM mail_index_scans
  WHERE mailbox_id = ${mailbox} AND folder IN ('${inboxIndexScan}', '${sentIndexScan}') AND ready = 1
) = 2`;

export const mailIndexCoverage = async (db: MailDatabase) => {
  const row = await db
    .prepare(`SELECT ${mailIndexReady(mailboxSql(db))} AS ready`)
    .first<{ ready: number }>();
  return row?.ready ? "complete" : "incomplete";
};

const matchesSubject = (alias: "m" | "newer", words = "?1") =>
  titleWordsSql(`${alias}.subject`, words);

// The candidate m is already scoped to a readable mailbox and is visible.
export const newestMatchingMailSubject = (words?: string) =>
  words === undefined
    ? latestConversationMessage(false)
    : `
  ${matchesSubject("m", words)}
  AND NOT EXISTS (
    SELECT 1 FROM mail_index_messages newer
    WHERE newer.mailbox_id = m.mailbox_id AND newer.thread_id = m.thread_id
      AND newer.deleted = 0 AND (newer.timestamp, newer.id) > (m.timestamp, m.id)
      AND ${matchesSubject("newer", words)}
  )`;

// Count threads in the same batch as the page, without loading message rows
// or evaluating subjects when browsing with an empty search box.
export const mailSearchCounts = (
  db: D1Database,
  accountId: string,
  words: readonly string[],
) =>
  db
    .prepare(
      `SELECT ${mailIndexReady("b.id")} AS ready,
       (SELECT count(DISTINCT m.thread_id) FROM mail_index_messages m
        WHERE m.mailbox_id = b.id AND m.deleted = 0
          ${words.length ? `AND ${matchesSubject("m", "?2")}` : ""}) AS count
     FROM mailboxes b WHERE ${mailboxAccess("b.id", "?1")}`,
    )
    .bind(accountId, ...(words.length ? [JSON.stringify(words)] : []));

// Pick the newest matching message per thread before ordering and limiting.
export const searchIndexedMailSubjects = async (
  db: MailDatabase,
  words: readonly string[],
  limit: number,
  sort: "recent" | "title" = "recent",
) => {
  const { results } = await db
    .prepare(
      `SELECT m.id, m.subject, m.timestamp, m.thread_id AS threadId, ${mailSearchPeopleColumns}
       FROM mail_index_messages m
       WHERE m.mailbox_id = ${mailboxSql(db)} AND m.deleted = 0
         AND ${scopedMailboxAccess(db, "m.mailbox_id")}
         AND ${newestMatchingMailSubject("?1")}
       ORDER BY ${sort === "title" ? "m.subject COLLATE NOCASE, m.id" : "m.timestamp DESC, m.id DESC"} LIMIT ?2`,
    )
    .bind(JSON.stringify(words), limit)
    .all<
      MailSearchPeople & {
        id: string;
        subject: string;
        timestamp: number;
        threadId: string;
      }
    >();
  return results;
};

export const searchIndexedMail = async (
  db: MailDatabase,
  query: MailSearch,
  ids?: readonly string[],
) => {
  if (hasEmptyContactFilter(query.contacts)) return [];
  const contact = contactFilterQuery(query.contacts);
  const bodyWords = query.bodyWords;
  const scope = mailScopeSql(db, ids);
  // Use the longest query term to narrow the phrase check within this mailbox.
  const anchor = bodyWords?.reduce((longest, word) =>
    word.length > longest.length ? word : longest,
  );
  const inThread = (alias: string) =>
    `${alias}.mailbox_id = m.mailbox_id AND ${alias}.thread_id = m.thread_id AND ${alias}.deleted = 0`;
  const matchesMessage = (alias: "m" | "newer") => `
    (?3 IS NULL OR ${alias}.timestamp >= ?3)
    AND (?4 IS NULL OR ${alias}.timestamp < ?4)
    AND ${matchesSubject(alias)}
    AND (?2 IS NULL OR lower(trim(${alias}.envelope_recipient)) = ?2 OR EXISTS (
      SELECT 1 FROM json_each(${alias}.people, '$.members') person
      WHERE lower(trim(json_extract(person.value, '$.address'))) = ?2
    ) OR (${alias}.people IS NULL AND
      (lower(trim(${alias}.sender)) = ?2 OR lower(trim(${alias}.recipient)) = ?2)
    ))
  `;
  const unreadMembers = unreadConversationMembers(db);
  const incomingPriority = classifiedPriority("incoming");
  const viewFilters = {
    all: "",
    sent: `AND EXISTS (SELECT 1 FROM mail_index_messages member
      WHERE ${inThread("member")} AND member.folder = 'sent')`,
    archive: "AND incoming.archived = 1",
    inbox: `AND incoming.archived = 0${db.readerAccount ? "" : ` AND ${incomingPriority} = 'signal'`}`,
    noise: `AND incoming.archived = 0 AND ${incomingPriority} = 'noise'`,
  };
  const statement = db.prepare(
    `
      WITH page_size(size) AS (VALUES (?7))
      ${
        bodyWords
          ? `, body_matches AS MATERIALIZED (
        SELECT term.mailbox_id, term.message_id
        FROM mail_body_terms term
        JOIN mail_body_text body ON body.mailbox_id = term.mailbox_id AND body.message_id = term.message_id
        WHERE term.mailbox_id IN ${scope} AND term.term = ?8 AND instr(body.words, ?9) > 0
      )`
          : ""
      }
      SELECT ${indexedMessageFields(db)}, incoming.id AS latestIncomingId,
        ${bodyWords ? "body.body" : "NULL"} AS bodyText,
        coalesce(incoming.archived, 0) AS archived,
        (SELECT count(*) ${unreadMembers}) AS unreadCount,
        (SELECT count(*) FROM mail_index_messages member WHERE ${inThread("member")}) AS messageCount,
        (SELECT member.timestamp FROM mail_index_messages member WHERE ${inThread("member")}
          ORDER BY member.timestamp DESC, member.id DESC LIMIT 1) AS lastMessageAt,
        ${
          contact.hasLegacyMembers
            ? `CASE WHEN ${contact.hasLegacyMembers} THEN (
            SELECT json_group_array(json_object(
              'from', member.sender, 'to', member.recipient, 'people', member.people
            )) FROM mail_index_messages member WHERE ${inThread("member")}
          ) END`
            : "NULL"
        } AS legacyMembers
      FROM mail_index_messages m
      ${
        bodyWords
          ? `JOIN body_matches matched ON matched.mailbox_id = m.mailbox_id AND matched.message_id = m.id
      JOIN mail_body_text body ON body.mailbox_id = m.mailbox_id AND body.message_id = m.id`
          : ""
      }
      LEFT JOIN mail_index_messages incoming ON incoming.mailbox_id = m.mailbox_id AND incoming.id = (${latestIncomingIdSql("m")})
      WHERE m.mailbox_id IN ${scope} AND m.deleted = 0
        AND ${scopedMailboxAccess(db, "m.mailbox_id")}
        AND (?5 IS NULL OR (m.timestamp, m.id) < (?5, ?6))
        AND ${matchesMessage("m")}
        AND NOT EXISTS (
          SELECT 1 FROM mail_index_messages newer
          WHERE ${inThread("newer")} AND (newer.timestamp, newer.id) > (m.timestamp, m.id)
            AND ${matchesMessage("newer")}
            ${bodyWords ? "AND newer.id IN (SELECT message_id FROM body_matches WHERE mailbox_id = newer.mailbox_id)" : ""}
        )
        ${viewFilters[query.view]}
        ${query.status === "all" ? "" : `AND ${query.status === "read" ? "NOT " : ""}EXISTS (SELECT 1 ${unreadMembers})`}
        ${contact.where}
      ORDER BY m.timestamp DESC, m.id DESC LIMIT (SELECT size FROM page_size)
    `,
  );
  const readPage = (cursor: MailCursor, limit: number) =>
    statement
      .bind(
        JSON.stringify(query.subjectWords),
        query.participantEmail,
        query.fromInclusive,
        query.toExclusive,
        cursor.timestamp,
        cursor.id,
        limit,
        ...(bodyWords ? [anchor!, ` ${bodyWords.join(" ")} `] : []),
        ...contact.values,
      )
      .all<
        IndexedThreadMember & {
          archived: number;
          latestIncomingId: string | null;
          unreadCount: number;
          messageCount: number;
          lastMessageAt: number;
          legacyMembers: string | null;
          bodyText: string | null;
        }
      >();
  const matches = [];
  let cursor = query.cursor;
  let limit = query.limit;
  while (matches.length < query.limit) {
    const { results } = await readPage(cursor, limit);
    for (const { legacyMembers, bodyText, ...row } of results) {
      if (legacyMembers) {
        const members = JSON.parse(legacyMembers) as Pick<
          IndexedThreadMember,
          "from" | "to" | "people"
        >[];
        if (
          !matchesContactFilters(
            query.contacts,
            members.flatMap((member) => withPeople(member).people.members),
          )
        )
          continue;
      }
      matches.push(
        presentMessage({
          ...row,
          excerpt:
            bodyWords && bodyText
              ? mailBodyExcerpt(bodyText, bodyWords)
              : undefined,
        }),
      );
      if (matches.length === query.limit) break;
    }
    const last = results.at(-1);
    if (!last || results.length < limit) break;
    cursor = { timestamp: last.timestamp, id: last.id };
    limit = bodyWords ? 24 : 100;
  }
  return matches;
};

export const listIndexedFolder = async (
  db: MailDatabase,
  ids: readonly string[],
  folder: MailFolder,
  cursor: MailCursor,
) => {
  const { results } = await db
    .prepare(
      `SELECT id, mailbox_id AS mailboxId, sender AS "from", recipient AS "to",
       subject, timestamp, body_preview AS bodyPreview
     FROM mail_index_messages
     WHERE mailbox_id IN ${mailScopeSql(db, ids)} AND folder = ?1 AND deleted = 0
       AND (?2 IS NULL OR (timestamp, id) < (?2, ?3))
     ORDER BY timestamp DESC, id DESC LIMIT 21`,
    )
    .bind(folder, cursor.timestamp, cursor.id)
    .all<{
      id: string;
      mailboxId: string;
      from: string;
      to: string;
      subject: string;
      timestamp: number;
      bodyPreview: string | null;
    }>();
  const messages = results.slice(0, 20);
  const last = messages.at(-1);
  return {
    messages,
    cursor: last && results.length > 20 ? `${last.timestamp}/${last.id}` : null,
  };
};

export const readIndexedMailMessage = async (db: MailDatabase, id: string) => {
  const row = await db
    .prepare(
      `SELECT ${indexedMessageFields(db)}, (${latestIncomingIdSql("m")}) AS latestIncomingId
       FROM mail_index_messages m
       WHERE m.mailbox_id = ${mailboxSql(db)} AND m.id = ? AND m.deleted = 0`,
    )
    .bind(id)
    .first<IndexedThreadMember & { latestIncomingId: string | null }>();
  return row && presentMessage(row);
};

export const readIndexedThreadPage = async (
  db: MailDatabase,
  id: string,
  cursor: MailCursor,
  limit: number,
) => {
  const { results } = await db
    .prepare(
      `SELECT ${indexedMessageFields(db)}, m.body_preview AS bodyPreview
       FROM mail_index_messages m
       WHERE m.mailbox_id = ${mailboxSql(db)} AND m.deleted = 0
         AND m.thread_id = (
           SELECT thread_id FROM mail_index_messages
           WHERE mailbox_id = ${mailboxSql(db)} AND id = ?1 AND deleted = 0
         )
         AND (?2 IS NULL OR (m.timestamp, m.id) > (?2, ?3))
       ORDER BY m.timestamp, m.id LIMIT ?4`,
    )
    .bind(id, cursor.timestamp, cursor.id, limit)
    .all<IndexedThreadMember & { bodyPreview: string | null }>();
  return results.map(presentMessage);
};

const latestConversationMessage = (incomingOnly: boolean) =>
  incomingOnly
    ? `m.id = (${latestIncomingIdSql("m")})`
    : `NOT EXISTS (
  SELECT 1 FROM mail_index_messages newer
  WHERE newer.mailbox_id = m.mailbox_id AND newer.thread_id = m.thread_id AND newer.deleted = 0
    AND (newer.timestamp, newer.id) > (m.timestamp, m.id)
)`;

const incomingConversation = (archived: string) =>
  `m.folder = 'inbox' AND m.archived = ${archived}`;
const conversationPriority = (priority: string) =>
  `${classifiedPriority("m")} = ${priority}`;

export const listConversations = async (
  db: MailDatabase,
  cursor: NonNullable<ReturnType<typeof conversationCursor>>,
  view: ConversationView,
  filters?: MailFilters,
  mailboxAddresses: readonly string[] = [],
  anchor?: string,
  ids?: readonly string[],
) => {
  const all = view === "all";
  const incoming = all ? "incoming" : "m";
  const contacts = filters
    ? await resolveContactFilters(db, filters, mailboxAddresses)
    : {};
  if (hasEmptyContactFilter(contacts)) return { messages: [], cursor: null };
  const contact = contactFilterQuery(contacts);
  const status = filters?.status ?? "all";
  const classify = isInboxView(view) && !db.readerAccount;
  const statement = db.prepare(
    `
    WITH page_size(size) AS (VALUES (?3))
    SELECT m.id, m.mailbox_id AS mailboxId, m.sender AS "from", m.timestamp AS sortAt,
           ${all ? "incoming.id" : "m.id"} AS latestIncomingId,
           ${all ? "coalesce(incoming.archived, 0)" : "m.archived"} AS archived,
           ${indexedSender(incoming)} AS senderAddress,
           ${db.readerAccount ? "NULL" : `(${senderPriority(incoming)})`} AS senderPriority,
           (SELECT json_group_array(json_object(
              'id', member.id, 'from', member.sender, 'to', member.recipient, 'subject', member.subject,
              'timestamp', member.timestamp, 'people', member.people, 'folder', member.folder,
              'unread', ${unreadSql(db, "member")}, 'archived', member.archived
            ) ORDER BY member.timestamp, member.id)
            FROM mail_index_messages member
            WHERE member.mailbox_id = m.mailbox_id AND member.thread_id = m.thread_id AND member.deleted = 0) AS metadata,
           (SELECT count(*) ${unreadConversationMembers(db)}) AS unreadCount
    FROM mail_index_messages m
    ${
      all
        ? `LEFT JOIN mail_index_messages incoming ON incoming.mailbox_id = m.mailbox_id AND incoming.id = (${latestIncomingIdSql("m")})`
        : ""
    }
    WHERE m.mailbox_id IN ${mailScopeSql(db, ids)} AND m.deleted = 0 ${all ? "" : `AND ${incomingConversation("?4")}`}
      AND ${scopedMailboxAccess(db, "m.mailbox_id")}
      ${classify ? `AND ${conversationPriority("?5")}` : ""}
      AND (?1 IS NULL OR (m.timestamp, m.id) < (?1, ?2))
      AND ${latestConversationMessage(!all)}
      ${status === "all" ? "" : `AND ${status === "read" ? "NOT " : ""}EXISTS (SELECT 1 ${unreadConversationMembers(db)})`}
      ${contact.where}
      ${
        anchor
          ? `AND m.thread_id = (
        SELECT thread_id FROM mail_index_messages WHERE mailbox_id = m.mailbox_id AND id = ? AND deleted = 0
      )`
          : ""
      }
    ORDER BY m.timestamp DESC, m.id DESC LIMIT (SELECT size FROM page_size)
  `,
  );
  const readPage = (after: typeof cursor, limit: number) =>
    statement
      .bind(
        after.timestamp,
        after.id,
        limit,
        ...(all ? [] : [view === "archive" ? 1 : 0]),
        ...(classify ? [view === "noise" ? "noise" : "signal"] : []),
        ...contact.values,
        ...(anchor ? [anchor] : []),
      )
      .all<{
        id: string;
        from: string;
        mailboxId: string;
        sortAt: number;
        latestIncomingId: string | null;
        archived: number;
        senderAddress: string | null;
        senderPriority: "signal" | "noise" | null;
        metadata: string;
        unreadCount: number;
      }>();
  const matches = [];
  let after = cursor;
  let limit = pageSize + 1;
  while (matches.length < pageSize + 1) {
    const { results } = await readPage(after, limit);
    for (const { metadata, ...row } of results) {
      const indexed = JSON.parse(metadata) as (IndexedThreadMember & {
        archived: number;
      })[];
      const members = indexed.map(withPeople);
      if (
        contact.where &&
        indexed.some(({ people }) => people === null) &&
        !matchesContactFilters(
          contacts,
          members.flatMap(({ people }) => people.members),
        )
      )
        continue;
      matches.push({ row, members });
      if (matches.length > pageSize) break;
    }
    const last = results.at(-1);
    if (!last || results.length < limit) break;
    after = { timestamp: last.sortAt, id: last.id };
    // Amortize the extra queries if we have to check a stretch of legacy rows.
    limit = 100;
  }
  const page = matches.slice(0, pageSize);
  const memberAddresses = new Map<string, string[]>();
  for (const { row, members } of page) {
    const addresses = memberAddresses.get(row.mailboxId) ?? [];
    for (const { people } of members) {
      if (people.sender) addresses.push(people.sender.address);
    }
    memberAddresses.set(row.mailboxId, addresses);
  }
  const rules = new Map(
    await Promise.all(
      [...memberAddresses].map(
        async ([id, addresses]) =>
          [
            id,
            await senderAppearanceRules(mailDatabase(db, id), addresses),
          ] as const,
      ),
    ),
  );
  const messages = page.map(
    ({
      row: { sortAt, archived, senderAddress, senderPriority, ...row },
      members: rawMembers,
    }) => {
      const rule = senderRule(senderAddress, senderPriority);
      const members = rawMembers.map((member) => ({
        ...member,
        people: applySenderAppearance(member.people, rules.get(row.mailboxId)!),
      }));
      const lastMessage = members.at(-1);
      const avatarMessage =
        members.find(
          (member) => member.folder === "inbox" && member.unread === 1,
        ) ??
        members.findLast((member) => member.folder === "inbox") ??
        lastMessage;
      const avatarSender = avatarMessage?.people.sender;
      const senders = new Map<string, MailPerson>();
      const folder = members.some(({ folder }) => folder === "inbox")
        ? "inbox"
        : "sent";
      for (const member of members.toReversed()) {
        const sender = member.people.sender;
        if (!sender || member.folder !== folder) continue;
        const key = normalizePersonEmail(sender.address);
        const previous = senders.get(key);
        if (!previous || (!previous.name && sender.name))
          senders.set(key, sender);
      }
      return {
        ...row,
        archived: archived === 1,
        unreadIncomingIds: members
          .filter(({ folder, unread }) => folder === "inbox" && unread === 1)
          .map(({ id }) => id),
        archivedIncomingIds: members
          .filter(
            ({ folder, archived }) => folder === "inbox" && archived === 1,
          )
          .map(({ id }) => id),
        ...(rule ? { senderRule: rule } : {}),
        ...(all ? {} : { receivedAt: sortAt }),
        subject: conversationSubject(members),
        lastMessageAt: lastMessage?.timestamp ?? sortAt,
        lastMessageId: lastMessage?.id ?? row.id,
        messageCount: members.length,
        participants: conversationPeople(members),
        senders: [...senders.values()],
        ...(avatarSender ? { avatarSender } : {}),
      };
    },
  );
  const last = page.at(-1)?.row;
  return {
    messages,
    cursor:
      last && matches.length > pageSize ? `${last.sortAt}/${last.id}` : null,
  };
};

export const readThread = async (db: MailDatabase, id: string) => {
  const { results } = await db
    .prepare(
      `
    SELECT ${indexedMessageFields(db)}, archived, m.envelope_recipient AS deliveryAddress,
           CASE WHEN m.folder = 'inbox' THEN ${indexedSender("m")} END AS senderAddress,
           ${db.readerAccount ? "NULL" : `CASE WHEN m.folder = 'inbox' THEN (${senderPriority("m")}) END`} AS senderPriority
    FROM mail_index_messages m
    WHERE mailbox_id = ${mailboxSql(db)} AND thread_id = (SELECT thread_id FROM mail_index_keys WHERE mailbox_id = ${mailboxSql(db)} AND identity = ?)
      AND deleted = 0
    ORDER BY timestamp, id
  `,
    )
    .bind(localIdentity(id))
    .all<
      IndexedThreadMember & {
        archived: number;
        deliveryAddress: string | null;
        senderAddress: string | null;
        senderPriority: "signal" | "noise" | null;
      }
    >();
  const incoming = results.findLast(({ folder }) => folder === "inbox");
  const rule = senderRule(incoming?.senderAddress, incoming?.senderPriority);
  return {
    archived: results.some(({ archived }) => archived === 1),
    ...(rule ? { senderRule: rule } : {}),
    messages: await withSenderAppearances(
      db,
      results.map(
        ({
          archived,
          deliveryAddress,
          senderAddress: _senderAddress,
          senderPriority: _senderPriority,
          ...message
        }) => ({
          ...presentMessage(message),
          archived: archived === 1,
          ...(deliveryAddress ? { deliveryAddress } : {}),
        }),
      ),
    ),
  };
};

// An authored reply carries the original's local ID as an index alias. In
// unified Mail, follow those links across owned mailboxes without merging
// their stored records or altering mailbox-scoped views.
export const linkedReplyThreads = async (
  db: MailDatabase,
  id: string,
  ids: readonly string[],
) => {
  const { results } = await db
    .prepare(
      `WITH RECURSIVE related(mailbox_id, thread_id) AS (
       SELECT mailbox_id, thread_id FROM mail_index_messages
       WHERE mailbox_id = ${mailboxSql(db)} AND id = ? AND deleted = 0
       UNION
       SELECT linked.mailbox_id, linked.thread_id FROM related
       JOIN mail_index_keys anchor USING (mailbox_id, thread_id)
       JOIN mail_index_keys linked ON linked.identity = anchor.identity
       WHERE anchor.identity GLOB 'mail:*'
         AND linked.mailbox_id <> anchor.mailbox_id
         AND linked.mailbox_id IN ${mailScopeSql(db, ids)}
     )
     SELECT m.mailbox_id AS mailboxId, min(m.id) AS id
     FROM related JOIN mail_index_messages m USING (mailbox_id, thread_id)
     WHERE m.deleted = 0 AND m.mailbox_id <> ${mailboxSql(db)}
     GROUP BY m.mailbox_id, m.thread_id`,
    )
    .bind(id)
    .all<{ mailboxId: string; id: string }>();
  return results;
};

export const readNoiseSenders = async (db: MailDatabase) => {
  const { results } = await db
    .prepare(
      `SELECT address FROM mail_sender_rules WHERE mailbox_id = ${mailboxSql(db)} AND priority = 'noise' ORDER BY address`,
    )
    .all<{ address: string }>();
  return { addresses: results.map(({ address }) => address) };
};

export const setSenderRule = (
  db: MailDatabase,
  { address, priority }: typeof SenderRule.Type,
  ids?: readonly string[],
) => {
  const sender = normalizePersonEmail(address);
  return priority === "automatic"
    ? db
        .prepare(
          `DELETE FROM mail_sender_rules WHERE mailbox_id IN ${mailScopeSql(db, ids)} AND address = ? AND ${scopedMailboxAccess(db, "mail_sender_rules.mailbox_id", "manage")}`,
        )
        .bind(sender)
        .run()
    : db
        .prepare(
          `
        INSERT INTO mail_sender_rules (mailbox_id, address, priority)
        SELECT id, ?, ? FROM mailboxes b WHERE id IN ${mailScopeSql(db, ids)}
          AND ${scopedMailboxAccess(db, "b.id", "manage")}
        ON CONFLICT(mailbox_id, address) DO UPDATE SET priority = excluded.priority
      `,
        )
        .bind(sender, priority)
        .run();
};

export const scanMail = async (
  db: MailDatabase,
  folder: MailFolder,
  bucket: R2Bucket,
  describe: (object: R2Object) => Promise<IndexedMail | null>,
  reconcile: boolean,
  incomingOnly = false,
  requirePeople = false,
) => {
  const scanId = incomingOnly
    ? "inbox:push"
    : folder === "inbox"
      ? inboxIndexScan
      : sentIndexScan;
  const state = await db
    .prepare(
      `SELECT cursor, scanned_at AS scannedAt, ready FROM mail_index_scans WHERE mailbox_id = ${mailboxSql(db)} AND folder = ?`,
    )
    .bind(scanId)
    .first<{ cursor: string | null; scannedAt: number; ready: number }>();
  if (state?.ready && !reconcile) return false;
  // A mailbox indexed by the older scan can be used while list headers backfill.
  const alreadyIndexed =
    folder === "inbox" && !state?.ready && !requirePeople
      ? await db
          .prepare(
            `SELECT ready FROM mail_index_scans WHERE mailbox_id = ${mailboxSql(db)} AND folder = 'inbox:people'`,
          )
          .first<{ ready: number }>()
      : null;
  const page = await bucket.list({
    limit: scanSize,
    ...(incomingOnly ? { prefix: "0-" } : {}),
    cursor: state?.cursor ?? undefined,
    include: ["customMetadata"],
  });
  const cutoff = Date.now() - pushLifetimeMs;
  const objects = incomingOnly
    ? page.objects.filter(
        (object) =>
          object.customMetadata?.notifyIncoming === "1" &&
          object.uploaded.getTime() >= cutoff,
      )
    : page.objects;
  // The separate recent-mail scan cannot get stuck behind a historical import.
  // Native incoming keys sort by reversed receipt time; stop at the push TTL.
  const lastKey = page.objects.at(-1)?.key;
  const beforeCutoff =
    incomingOnly &&
    lastKey &&
    9_999_999_999_999 - Number(lastKey.slice(2, 15)) < cutoff;
  const more = page.truncated && !beforeCutoff;
  if (objects.length) {
    const { results } = await db
      .prepare(
        `SELECT id FROM mail_index_messages
         WHERE mailbox_id = ${mailboxSql(db)} AND (deleted <> 0 OR (people IS NOT NULL AND (folder = 'sent' OR list_mail IS NOT NULL)))
           AND id IN (SELECT value FROM json_each(?))`,
      )
      .bind(JSON.stringify(objects.map(({ key }) => key)))
      .all<{ id: string }>();
    const known = new Set(results.map(({ id }) => id));
    const missing = objects.filter(({ key }) => !known.has(key));
    const indexed: IndexedMail[] = [];
    for (let offset = 0; offset < missing.length; offset += 4) {
      const messages = await Promise.all(
        missing.slice(offset, offset + 4).map(describe),
      );
      for (const message of messages) if (message) indexed.push(message);
    }
    if (indexed.length)
      await db.batch(
        (
          await Promise.all(
            indexed.map((mail) => indexMailStatements(db, mail, incomingOnly)),
          )
        ).flat(),
      );
  }
  await db
    .prepare(
      `
    INSERT INTO mail_index_scans (mailbox_id, folder, cursor, scanned_at, ready) VALUES (${mailboxSql(db)}, ?1, ?2, ?3, ?4)
    ON CONFLICT(mailbox_id, folder) DO UPDATE SET cursor = excluded.cursor, scanned_at = excluded.scanned_at, ready = excluded.ready
    WHERE mail_index_scans.cursor IS ?5 AND mail_index_scans.scanned_at = ?6
  `,
    )
    .bind(
      scanId,
      more && page.truncated ? page.cursor : null,
      Date.now(),
      state?.ready || !page.truncated ? 1 : 0,
      state?.cursor ?? null,
      state?.scannedAt ?? -1,
    )
    .run();
  return page.truncated && !state?.ready && !alreadyIndexed?.ready;
};
