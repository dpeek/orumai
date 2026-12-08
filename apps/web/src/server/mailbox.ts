import type { D1Database, R2Bucket } from "@cloudflare/workers-types";
import { Schema } from "effect";
import { MailMessageId } from "../inbox-contract.ts";
import { ownerId } from "./auth.ts";
import { PersonEmail, normalizePersonEmail } from "../people-contract.ts";

import {
  defaultMailboxId,
  type Mailbox,
  retiredMailAddress,
} from "../mail-settings-contract.ts";
export { defaultMailboxId } from "../mail-settings-contract.ts";
import { MailboxId } from "@orumai/core/mail-import";
export { MailboxId } from "@orumai/core/mail-import";
export type MailDatabase = D1Database & {
  readonly mailboxId: string;
  readonly accountId?: string;
  readonly readerAccount?: string;
};

// Scope is explicit at every mail query; this adapter does not rewrite SQL.
export const mailDatabase = (
  db: D1Database,
  id: string,
  accountId?: string,
): MailDatabase => {
  const mailboxId = Schema.decodeUnknownSync(MailboxId)(id);
  return new Proxy(db, {
    get(target, property) {
      if (property === "mailboxId") return mailboxId;
      if (property === "accountId") return accountId;
      if (property === "readerAccount")
        return accountId === ownerId ? undefined : accountId;
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as MailDatabase;
};

// Only a validated identifier can become a SQL literal. Existing numbered
// query parameters remain stable while the ownership predicate stays visible.
export const mailboxSql = (db: MailDatabase) =>
  `'${Schema.decodeUnknownSync(MailboxId)(db.mailboxId)}'`;

export const mailboxSetSql = (ids: readonly string[]) =>
  `(${ids.map((id) => `'${Schema.decodeUnknownSync(MailboxId)(id)}'`).join(", ")})`;

export const mailScopeSql = (db: MailDatabase, ids?: readonly string[]) =>
  ids ? mailboxSetSql(ids) : `(${mailboxSql(db)})`;

export const findMailbox = (db: D1Database, id: string, accountId: string) => {
  return db
    .prepare(
      "SELECT id, owner_account_id AS ownerAccountId, name FROM mailboxes WHERE id = ? AND owner_account_id = ?",
    )
    .bind(id, accountId)
    .first<{ id: string; ownerAccountId: string; name: string }>();
};

export const signInMailbox = (mailbox: string) => `EXISTS (
  SELECT 1 FROM mail_inbound_routes route
  JOIN oneapp_auth_identifiers i ON route.address = lower(trim(i.value))
  WHERE route.mailbox_id = ${mailbox} AND i.subject_id = '${ownerId}'
    AND i.namespace = 'email' AND i.active = 1
)`;

export const mailboxAccess = (
  mailbox: string,
  account: string,
  permission: "read" | "manage" = "read",
) => `EXISTS (
  SELECT 1 FROM mailboxes access_box
  JOIN accounts access_account ON access_account.id = ${account} AND access_account.active = 1
  LEFT JOIN mailbox_grants g ON g.mailbox_id = access_box.id AND g.account_id = access_account.id
  WHERE access_box.id = ${mailbox} AND CASE
    WHEN access_box.id = '${defaultMailboxId}' THEN
      access_account.id = '${ownerId}' AND access_box.owner_account_id = access_account.id
    WHEN ${signInMailbox("access_box.id")} THEN
      access_account.id = '${ownerId}' ${permission === "manage" ? "AND g.can_manage = 1" : ""}
    ELSE g.can_read = 1 ${permission === "manage" ? "AND g.can_manage = 1" : ""}
  END
)`;

export const scopedMailboxAccess = (
  db: MailDatabase,
  mailbox = mailboxSql(db),
  permission: "read" | "manage" = "read",
) =>
  db.accountId
    ? mailboxAccess(
        mailbox,
        `'${db.accountId.replaceAll("'", "''")}'`,
        permission,
      )
    : "1";

export const canAccessMailbox = async (
  db: MailDatabase,
  permission: "read" | "manage" = "read",
) =>
  Boolean(
    (
      await db
        .prepare(
          `SELECT ${scopedMailboxAccess(db, mailboxSql(db), permission)} AS allowed`,
        )
        .first<{ allowed: number }>()
    )?.allowed,
  );

export const readableMailboxes = async (db: D1Database, accountId: string) => {
  const { results } = await db
    .prepare(
      `SELECT b.id, b.name, r.address,
       ${mailboxAccess("b.id", "?1", "manage")} AS canManage
     FROM mailboxes b
     LEFT JOIN mail_inbound_routes r ON r.mailbox_id = b.id
     WHERE ${mailboxAccess("b.id", "?1")}
     ORDER BY b.id = '${defaultMailboxId}' DESC, b.id`,
    )
    .bind(accountId)
    .all<Mailbox & { canManage: number }>();
  return results;
};

export const mailboxReaders = async (db: MailDatabase) => {
  const { results } = await db
    .prepare(
      `SELECT a.id AS accountId FROM accounts a
       WHERE ${mailboxAccess(mailboxSql(db), "a.id")}`,
    )
    .all<{ accountId: string }>();
  return results.map(({ accountId }) => accountId);
};

export const indexedMessageMailbox = (
  db: D1Database,
  ids: readonly string[],
  id: string,
) =>
  db
    .prepare(
      `SELECT mailbox_id AS mailboxId FROM mail_index_messages
   WHERE mailbox_id IN ${mailboxSetSql(ids)} AND id = ?
   ORDER BY mailbox_id = '${defaultMailboxId}' DESC, mailbox_id LIMIT 1`,
    )
    .bind(id)
    .first<{ mailboxId: string }>();

export const requireMailbox = async (
  db: D1Database,
  id: string,
  accountId: string,
) => {
  Schema.decodeUnknownSync(MailboxId)(id);
  const mailbox = await findMailbox(db, id, accountId);
  if (!mailbox) throw new Error("Mailbox is unavailable to this account");
  return mailbox;
};

export const ensureDefaultMailbox = async (
  db: D1Database,
  sendingAddress?: string,
) => {
  await db
    .prepare(
      "INSERT OR IGNORE INTO mailboxes (id, owner_account_id, name) SELECT ?, id, 'Personal' FROM accounts WHERE id = ?",
    )
    .bind(defaultMailboxId, ownerId)
    .run();
  await requireMailbox(db, defaultMailboxId, ownerId);
  const sender = normalizePersonEmail(sendingAddress ?? "");
  if (sender && sender !== retiredMailAddress) {
    Schema.decodeUnknownSync(PersonEmail)(sender);
    await db
      .prepare(
        "INSERT OR IGNORE INTO mailbox_addresses (address, mailbox_id, can_send) VALUES (?, ?, 1)",
      )
      .bind(sender, defaultMailboxId)
      .run();
  }
};

export const mailboxIdentities = async (
  db: MailDatabase,
  ids?: readonly string[],
) => {
  const scope = mailScopeSql(db, ids);
  const { results } = await db
    .prepare(
      `SELECT address, max(canReceive) AS canReceive, max(canSend) AS canSend
       FROM (
         SELECT address, 1 AS canReceive, 0 AS canSend FROM mail_inbound_routes WHERE mailbox_id IN ${scope}
         UNION ALL
         SELECT address, 0, can_send FROM mailbox_addresses WHERE mailbox_id IN ${scope} AND can_send = 1
       ) GROUP BY address ORDER BY address`,
    )
    .all<{ address: string; canReceive: number; canSend: number }>();
  return results;
};

export const resolveMailRecipient = async (
  db: D1Database,
  recipient: string,
) => {
  const address = normalizePersonEmail(recipient);
  if (!Schema.is(PersonEmail)(address)) return null;
  const route = await db
    .prepare(
      "SELECT mailbox_id AS mailboxId FROM mail_inbound_routes WHERE address = ?",
    )
    .bind(address)
    .first<{ mailboxId: string }>();
  return route?.mailboxId ?? null;
};

// Existing personal-mailbox objects retain their keys and URLs. New mailboxes
// have disjoint prefixes. The root namespace also retains older timestamp keys.
export const mailboxBucket = (
  bucket: R2Bucket,
  mailboxId: string,
): R2Bucket => {
  Schema.decodeUnknownSync(MailboxId)(mailboxId);
  const prefix =
    mailboxId === defaultMailboxId ? "" : `mailboxes/${mailboxId}/`;
  const key = (id: string) => {
    if (!Schema.is(MailMessageId)(id))
      throw new Error("Invalid mail object key");
    return prefix + id;
  };
  const object = <T extends { key: string }>(value: T | null): T | null =>
    value &&
    new Proxy(value, {
      get(target, property) {
        if (property === "key") return target.key.slice(prefix.length);
        const result = Reflect.get(target, property, target);
        return typeof result === "function" ? result.bind(target) : result;
      },
    });
  return new Proxy(bucket, {
    get(target, property) {
      switch (property) {
        case "get":
          return async (id: string, options?: Parameters<R2Bucket["get"]>[1]) =>
            object(await target.get(key(id), options));
        case "head":
          return async (id: string) => object(await target.head(key(id)));
        case "put":
          return async (
            id: string,
            value: Parameters<R2Bucket["put"]>[1],
            options?: Parameters<R2Bucket["put"]>[2],
          ) => object(await target.put(key(id), value, options));
        case "delete":
          return (ids: string | string[]) =>
            target.delete(Array.isArray(ids) ? ids.map(key) : key(ids));
        case "list":
          return async (options?: Parameters<R2Bucket["list"]>[0]) => {
            const page = await target.list({
              ...options,
              prefix,
              delimiter: "/",
            });
            return {
              ...page,
              objects: page.objects
                .filter(
                  (value) =>
                    value.key.startsWith(prefix) &&
                    Schema.is(MailMessageId)(value.key.slice(prefix.length)),
                )
                .map((value) => object(value)!),
            };
          };
        default:
          throw new Error("Unsupported mailbox storage operation");
      }
    },
  });
};

export const scopeMailStore = <
  T extends {
    DB: D1Database;
    INBOX_MESSAGES: R2Bucket;
    SENT_MESSAGES: R2Bucket;
  },
>(
  env: T,
  mailboxId: string,
  accountId?: string,
) => ({
  ...env,
  DB: mailDatabase(env.DB, mailboxId, accountId),
  INBOX_MESSAGES: mailboxBucket(env.INBOX_MESSAGES, mailboxId),
  SENT_MESSAGES: mailboxBucket(env.SENT_MESSAGES, mailboxId),
});
