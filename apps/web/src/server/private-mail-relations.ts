import type { D1Database } from "@cloudflare/workers-types";
import { Schema } from "effect";
import {
  ItemReference,
  workspaceItemReference,
} from "../item-reference-contract.ts";
import {
  ItemRelationEndpoints,
  type PrivateRelatedItem,
  type PrivateRelatedItems,
  type PrivateRelationQuery,
} from "../item-relations-contract.ts";
import {
  catalogItemsFormat,
  type parseItemCursor,
} from "../item-sync-contract.ts";
import type { ItemKind } from "../items-contract.ts";
import { searchLimit, searchWords } from "../search-contract.ts";
import { taskPath } from "../tasks-contract.ts";
import { readableItemReference, validItemId } from "./items-store.ts";
import {
  describeMailConversation,
  mailConversationFields,
  ownedReadableConversations,
  resolveMailMessageReference,
  visibleConversation,
  type MailConversationFields,
} from "./mail-conversation-items.ts";
import { mailboxAccess } from "./mailbox.ts";
import { itemReadSources, type WorkspaceActor } from "./workspace-access.ts";

const privateScope = (
  actor: WorkspaceActor,
  revision: string,
  write = false,
) => {
  const mail = ownedReadableConversations(actor, write ? "manage" : "read");
  return {
    sql: `${mail.sql}, private_workspace AS (
      SELECT w.account_id, w.workspace_id, r.writable
      FROM (${itemReadSources}) r JOIN private_contact_workspaces w
        ON w.account_id = r.accountId AND w.workspace_id = r.workspaceId
      WHERE r.accessRevision = ? ${write ? "AND r.writable" : ""}
    )`,
    bindings: [...mail.bindings, revision],
  };
};

const workspaceEndpoint = `JOIN workspace_items i ON i.workspace_id = w.workspace_id AND i.id = p.workspace_item_id
  JOIN items a ON a.account_id = p.account_id AND a.id = i.id
    AND a.kind = i.kind AND a.revision = i.revision`;
const taskVisible = `i.kind = 'task' AND ${validItemId("i.id")}`;
const matchesMailMessage = (message: string) =>
  `(${message} IS NULL OR EXISTS (
    SELECT 1 FROM mail_index_messages m WHERE m.mailbox_id = c.mailbox_id
      AND m.thread_id = c.thread_id AND m.id = ${message} AND m.deleted = 0
  ))`;

const eligibleEndpoints = `FROM pairs p
  JOIN private_workspace w ON w.account_id = p.account_id
  JOIN readable_conversations c ON c.account_id = p.account_id AND c.item_id = p.mail_id
  ${workspaceEndpoint}
  CROSS JOIN requested req
  WHERE ${visibleConversation} AND ${validItemId("c.item_id")}
    AND ${readableItemReference(catalogItemsFormat, true)}`;

type RelationRow = MailConversationFields & {
  workspaceId: string;
  itemId: string;
  kind: ItemKind;
  title: string;
  canUnlink: number;
};

const relationResult = (row: RelationRow) => {
  const mail = describeMailConversation(row);
  if (!mail) return [];
  const { workspaceId, itemId, title, kind, canUnlink } = row;
  return [
    {
      mail,
      item: {
        reference: workspaceItemReference({ workspaceId, id: itemId }),
        title,
        kind,
      },
      canUnlink: Boolean(canUnlink),
    },
  ];
};

// Both directions use the same live snapshot. No private rows or counts are
// part of the workspace feed, and callers query again when they reconnect.
export const listPrivateMailRelations = async (
  db: D1Database,
  actor: WorkspaceActor,
  input: unknown,
  accessRevision: string,
) => {
  if (!Schema.is(ItemReference)(input)) return [];
  const scope = privateScope(actor, accessRevision);
  const fromMail = input.source === "mail";
  const { results } = await db
    .prepare(
      `${scope.sql}, requested(id, scope_id, message_id) AS (VALUES (?, ?, ?)),
      neighbours AS (
        SELECT r.account_id, r.second_id AS id FROM private_workspace w
        JOIN item_relations r ON r.account_id = w.account_id
        JOIN requested req ON r.first_id = req.id
        UNION ALL
        SELECT r.account_id, r.first_id FROM private_workspace w
        JOIN item_relations r ON r.account_id = w.account_id
        JOIN requested req ON r.second_id = req.id
      ), pairs(account_id, mail_id, workspace_item_id) AS (
        SELECT n.account_id, ${fromMail ? "req.id, n.id" : "n.id, req.id"}
        FROM neighbours n CROSS JOIN requested req
      )
      SELECT ${mailConversationFields}, w.workspace_id AS workspaceId,
        i.id AS itemId, i.kind, i.title,
        w.writable AND ${mailboxAccess("c.mailbox_id", "w.account_id", "manage")} AS canUnlink
      ${eligibleEndpoints} AND ${fromMail ? "c.mailbox_id" : "w.workspace_id"} = req.scope_id
        AND ${matchesMailMessage("req.message_id")}
      ORDER BY ${fromMail ? "i.title" : "subject"} COLLATE NOCASE, i.id, c.item_id`,
    )
    .bind(
      ...scope.bindings,
      ...(input.source === "mail"
        ? [input.conversationItemId, input.mailboxId, input.messageId ?? null]
        : [input.id, input.workspaceId, null]),
    )
    .all<RelationRow>();
  return results.flatMap(relationResult);
};

export const setPrivateMailRelation = async (
  db: D1Database,
  actor: WorkspaceActor,
  endpoints: unknown,
  linked: boolean,
  accessRevision: string,
  taskOnly = false,
) => {
  if (!Schema.is(ItemRelationEndpoints)(endpoints)) return null;
  const { source, target } = endpoints;
  const [mail, item] =
    source.source === "mail" ? [source, target] : [target, source];
  if (mail.source !== "mail" || item.source !== "workspace") return null;
  if (item.id === mail.conversationItemId) return null;
  const scope = privateScope(actor, accessRevision, true);
  const withPair = `${scope.sql}, requested(mail_id, item_id, mailbox_id, workspace_id, message_id) AS (VALUES (?, ?, ?, ?, ?)),
    pairs(account_id, mail_id, workspace_item_id) AS (
      SELECT w.account_id, req.mail_id, req.item_id FROM private_workspace w CROSS JOIN requested req
    ), allowed AS (
      SELECT p.account_id, min(p.mail_id, p.workspace_item_id) AS first_id,
        max(p.mail_id, p.workspace_item_id) AS second_id
      ${eligibleEndpoints} AND c.mailbox_id = req.mailbox_id AND w.workspace_id = req.workspace_id
        AND ${matchesMailMessage("req.message_id")} ${taskOnly ? `AND ${taskVisible}` : ""}
    )`;
  const bindings = [
    ...scope.bindings,
    mail.conversationItemId,
    item.id,
    mail.mailboxId,
    item.workspaceId,
    mail.messageId ?? null,
  ];
  const write = linked
    ? "INSERT INTO item_relations (account_id, first_id, second_id) SELECT * FROM allowed WHERE true ON CONFLICT DO NOTHING"
    : "DELETE FROM item_relations WHERE (account_id, first_id, second_id) IN (SELECT * FROM allowed)";
  const [result, allowed] = await db.batch([
    db.prepare(`${withPair} ${write}`).bind(...bindings),
    db.prepare(`${withPair} SELECT 1 FROM allowed`).bind(...bindings),
  ]);
  return allowed!.results.length ? result!.meta.changes > 0 : null;
};

type Access = NonNullable<ReturnType<typeof parseItemCursor>>;

export const readPrivateTaskMailRelations = async (
  db: D1Database,
  actor: WorkspaceActor,
  { origin, query }: typeof PrivateRelationQuery.Type,
  access: Access,
): Promise<typeof PrivateRelatedItems.Type | null> => {
  const { workspaceId, accessRevision } = access;
  if (origin.source === "workspace" && origin.workspaceId !== workspaceId)
    return null;
  const fromMail = origin.source === "mail";
  const mail = fromMail
    ? await resolveMailMessageReference(db, actor, origin)
    : null;
  const reference =
    origin.source === "workspace"
      ? origin
      : mail && { ...mail, messageId: origin.id };
  if (!reference) return null;
  const scope = privateScope(actor, accessRevision);
  const source = await db
    .prepare(
      `${scope.sql}
     SELECT w.writable AND EXISTS (
       SELECT 1 FROM mailboxes b WHERE b.owner_account_id = w.account_id
         AND ${mailboxAccess("b.id", "w.account_id", "manage")}
         ${mail ? "AND b.id = ?" : ""}
     ) AS canWrite
     FROM private_workspace w
     ${
       mail
         ? `JOIN readable_conversations c ON c.account_id = w.account_id AND c.mailbox_id = ? AND c.item_id = ?
          AND ${matchesMailMessage("?")}`
         : `JOIN workspace_items i ON i.workspace_id = w.workspace_id AND i.id = ?
          JOIN items a ON a.account_id = w.account_id AND a.id = i.id AND a.kind = i.kind AND a.revision = i.revision
          AND ${taskVisible}`
     }
     WHERE w.workspace_id = ?`,
    )
    .bind(
      ...scope.bindings,
      ...(mail
        ? [
            mail.mailboxId,
            mail.mailboxId,
            mail.conversationItemId,
            origin.id,
            origin.id,
          ]
        : [origin.id]),
      workspaceId,
    )
    .first<{ canWrite: number }>();
  if (!source) return null;
  const canWrite = Boolean(source.canWrite);
  const rows =
    query === undefined
      ? await listPrivateMailRelations(db, actor, reference, accessRevision)
      : canWrite
        ? await searchPrivateTaskMailTargets(
            db,
            actor,
            reference,
            access,
            query,
          )
        : [];
  const items = rows.flatMap<typeof PrivateRelatedItem.Type>(
    ({ item, mail, canUnlink }) => {
      if (item.kind !== "task" || item.reference.workspaceId !== workspaceId)
        return [];
      return fromMail
        ? [
            {
              ...item,
              id: item.reference.id,
              kind: "task",
              href: taskPath(item.reference.id),
              canUnlink,
            },
          ]
        : [
            {
              ...mail,
              id: mail.reference.conversationItemId,
              kind: "mail-conversation",
              canUnlink,
            },
          ];
    },
  );
  return { origin: reference, canWrite, items };
};

const searchPrivateTaskMailTargets = async (
  db: D1Database,
  actor: WorkspaceActor,
  origin: ItemReference,
  { workspaceId, accessRevision }: Access,
  query: string,
) => {
  const scope = privateScope(actor, accessRevision, true);
  const fromMail = origin.source === "mail";
  const { results } = await db
    .prepare(
      `${scope.sql}, requested(id, workspace_id, mailbox_id, message_id) AS (VALUES (?, ?, ?, ?)),
     pairs(account_id, mail_id, workspace_item_id) AS (
       SELECT w.account_id, ${fromMail ? "req.id, candidate.id" : "candidate.item_id, req.id"}
       FROM private_workspace w CROSS JOIN requested req
       ${
         fromMail
           ? "JOIN workspace_items candidate ON candidate.workspace_id = w.workspace_id AND candidate.kind = 'task'"
           : "JOIN readable_conversations candidate ON candidate.account_id = w.account_id"
       }
       WHERE w.workspace_id = req.workspace_id
     ), choices AS (
       SELECT ${mailConversationFields}, w.workspace_id AS workspaceId,
         i.id AS itemId, i.kind, i.title, i.updated_at, 1 AS canUnlink,
         (SELECT max(m.timestamp) FROM mail_index_messages m
          WHERE m.mailbox_id = c.mailbox_id AND m.thread_id = c.thread_id AND m.deleted = 0) AS mail_updated_at
       ${eligibleEndpoints} AND ${taskVisible}
         AND ${fromMail ? `c.mailbox_id = req.mailbox_id AND ${matchesMailMessage("req.message_id")}` : "1"}
         AND NOT EXISTS (
           SELECT 1 FROM item_relations r WHERE r.account_id = p.account_id
             AND r.first_id = min(p.mail_id, p.workspace_item_id)
             AND r.second_id = max(p.mail_id, p.workspace_item_id)
         )
     )
     SELECT * FROM choices WHERE NOT EXISTS (
       SELECT 1 FROM json_each(?) WHERE instr(lower(${fromMail ? "title" : "subject"}), lower(value)) = 0
     )
     ORDER BY ${fromMail ? "updated_at DESC, itemId" : "mail_updated_at DESC, conversationItemId"}
     LIMIT ${searchLimit}`,
    )
    .bind(
      ...scope.bindings,
      fromMail ? origin.conversationItemId : origin.id,
      workspaceId,
      fromMail ? origin.mailboxId : null,
      fromMail ? (origin.messageId ?? null) : null,
      JSON.stringify(searchWords(query)),
    )
    .all<RelationRow>();
  return results.flatMap(relationResult);
};
