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
  type PrivateRelationChoices,
} from "../item-relations-contract.ts";
import {
  catalogItemsFormat,
  type parseItemCursor,
} from "../item-sync-contract.ts";
import type { ItemKind } from "../items-contract.ts";
import { searchLimit, searchWords } from "../search-contract.ts";
import { itemHref } from "../item-paths.ts";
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
  workspaceId?: string,
) => {
  const mail = ownedReadableConversations(actor, write ? "manage" : "read");
  return {
    sql: `${mail.sql}, private_workspace AS (
      SELECT w.account_id, w.workspace_id, r.writable
      FROM (${itemReadSources}) r JOIN private_contact_workspaces w
        ON w.account_id = r.accountId AND w.workspace_id = r.workspaceId
      WHERE r.accessRevision = ? ${write ? "AND r.writable" : ""}
        ${workspaceId ? "AND w.workspace_id = ?" : ""}
    )`,
    bindings: [
      ...mail.bindings,
      revision,
      ...(workspaceId ? [workspaceId] : []),
    ],
  };
};

const workspaceEndpoint = (
  id: string,
) => `JOIN workspace_items i ON i.workspace_id = w.workspace_id AND i.id = ${id}
  JOIN items a ON a.account_id = w.account_id AND a.id = i.id
    AND a.kind = i.kind AND a.revision = i.revision`;
const eligibleWorkspaceItem = `${readableItemReference(catalogItemsFormat, true)}
  AND (i.kind <> 'file' OR EXISTS (
    SELECT 1 FROM workspace_files f WHERE f.workspace_id = i.workspace_id AND f.item_id = i.id
  ))
  AND (i.kind <> 'view' OR EXISTS (
    SELECT 1 FROM saved_views v WHERE v.account_id = w.account_id AND v.item_id = i.id
      AND v.deleted_receipt IS NULL AND CASE WHEN json_valid(v.definition)
        THEN json_type(v.definition, '$.query.workspaceIds') IS NULL END
  ))`;
const matchesMailMessage = (message: string) =>
  `(${message} IS NULL OR EXISTS (
    SELECT 1 FROM mail_index_messages m WHERE m.mailbox_id = c.mailbox_id
      AND m.thread_id = c.thread_id AND m.id = ${message} AND m.deleted = 0
  ))`;

const eligibleEndpoints = `FROM pairs p
  JOIN private_workspace w ON w.account_id = p.account_id
  JOIN readable_conversations c ON c.account_id = p.account_id AND c.item_id = p.mail_id
  ${workspaceEndpoint("p.workspace_item_id")}
  CROSS JOIN requested req
  WHERE ${visibleConversation} AND ${validItemId("c.item_id")}
    AND ${eligibleWorkspaceItem}`;

const mailTimestamp = `(SELECT m.timestamp FROM mail_index_messages m
  WHERE m.mailbox_id = c.mailbox_id AND m.thread_id = c.thread_id AND m.deleted = 0
  ORDER BY m.timestamp DESC, m.id DESC LIMIT 1)`;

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
export const privateMailMatches = (
  actor: WorkspaceActor,
  input: ItemReference,
  accessRevision: string,
  workspaceId?: string,
) => {
  const scope = privateScope(actor, accessRevision, false, workspaceId);
  const fromMail = input.source === "mail";
  return {
    sql: `${scope.sql}, requested(id, scope_id, message_id) AS (VALUES (?, ?, ?)),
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
      ),
      private_matches AS (
        SELECT ${mailConversationFields}, c.thread_id AS threadId,
          w.workspace_id AS workspaceId, i.id AS itemId, i.kind, i.title,
          w.writable AND ${mailboxAccess("c.mailbox_id", "w.account_id", "manage")} AS canUnlink
        ${eligibleEndpoints} AND ${fromMail ? "c.mailbox_id" : "w.workspace_id"} = req.scope_id
          AND ${matchesMailMessage("req.message_id")}
      )`,
    bindings: [
      ...scope.bindings,
      ...(fromMail
        ? [input.conversationItemId, input.mailboxId, input.messageId ?? null]
        : [input.id, input.workspaceId, null]),
    ],
  };
};

const privateRelationRows = (
  db: D1Database,
  actor: WorkspaceActor,
  input: ItemReference,
  accessRevision: string,
  workspaceId?: string,
) => {
  const matches = privateMailMatches(actor, input, accessRevision, workspaceId);
  return db
    .prepare(
      `${matches.sql}
      SELECT * FROM private_matches
      ORDER BY ${input.source === "mail" ? "title" : "subject"} COLLATE NOCASE,
        itemId, conversationItemId`,
    )
    .bind(...matches.bindings);
};

export const listPrivateMailRelations = async (
  db: D1Database,
  actor: WorkspaceActor,
  input: unknown,
  accessRevision: string,
) => {
  if (!Schema.is(ItemReference)(input)) return [];
  const { results } = await privateRelationRows(
    db,
    actor,
    input,
    accessRevision,
  ).all<RelationRow>();
  return results.flatMap(relationResult);
};

export const setPrivateMailRelation = async (
  db: D1Database,
  actor: WorkspaceActor,
  endpoints: unknown,
  linked: boolean,
  accessRevision: string,
  workspaceId?: string,
) => {
  if (!Schema.is(ItemRelationEndpoints)(endpoints)) return null;
  const { source, target } = endpoints;
  const [mail, item] =
    source.source === "mail" ? [source, target] : [target, source];
  if (mail.source !== "mail" || item.source !== "workspace") return null;
  if (item.id === mail.conversationItemId) return null;
  const scope = privateScope(actor, accessRevision, true, workspaceId);
  const withPair = `${scope.sql}, requested(mail_id, item_id, mailbox_id, workspace_id, message_id) AS (VALUES (?, ?, ?, ?, ?)),
    pairs(account_id, mail_id, workspace_item_id) AS (
      SELECT w.account_id, req.mail_id, req.item_id FROM private_workspace w CROSS JOIN requested req
    ), allowed AS (
      SELECT p.account_id, min(p.mail_id, p.workspace_item_id) AS first_id,
        max(p.mail_id, p.workspace_item_id) AS second_id
      ${eligibleEndpoints} AND c.mailbox_id = req.mailbox_id AND w.workspace_id = req.workspace_id
        AND ${matchesMailMessage("req.message_id")}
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

export const readPrivateMailRelations = async (
  db: D1Database,
  actor: WorkspaceActor,
  { origin, query }: typeof PrivateRelationQuery.Type,
  access: Access,
): Promise<typeof PrivateRelatedItems.Type | null> => {
  const { workspaceId, accessRevision } = access;
  if (origin.source === "workspace" && origin.workspaceId !== workspaceId)
    return null;
  const reference =
    origin.source === "mail" && "id" in origin
      ? await resolveMailMessageReference(db, actor, origin).then(
          (mail) => mail && { ...mail, messageId: origin.id },
        )
      : origin;
  if (!reference) return null;
  const fromMail = reference.source === "mail";
  const scope = privateScope(actor, accessRevision, false, workspaceId);
  const originAccess = db
    .prepare(
      `${scope.sql}
       SELECT w.writable AND EXISTS (
         SELECT 1 FROM mailboxes b WHERE b.owner_account_id = w.account_id
           AND ${mailboxAccess("b.id", "w.account_id", "manage")}
           ${fromMail ? "AND b.id = c.mailbox_id" : ""}
       ) AS canWrite
       FROM private_workspace w
       ${
         fromMail
           ? `JOIN readable_conversations c ON c.account_id = w.account_id
               AND c.mailbox_id = ? AND c.item_id = ?
               AND ${validItemId("c.item_id")} AND ${visibleConversation}
               AND ${matchesMailMessage("?")}`
           : `${workspaceEndpoint("?")} WHERE ${eligibleWorkspaceItem}`
       }`,
    )
    .bind(
      ...scope.bindings,
      ...(fromMail
        ? [
            reference.mailboxId,
            reference.conversationItemId,
            reference.messageId ?? null,
            reference.messageId ?? null,
          ]
        : [reference.id]),
    );
  const [authorization, matches] = await db.batch([
    originAccess,
    query === undefined
      ? privateRelationRows(db, actor, reference, accessRevision, workspaceId)
      : privateMailTargetRows(db, actor, reference, access, query),
  ]);
  const source = authorization!.results[0] as { canWrite: number } | undefined;
  if (!source) return null;
  const canWrite = Boolean(source.canWrite);
  const rows =
    query !== undefined && !canWrite
      ? []
      : (matches!.results as RelationRow[]).flatMap(relationResult);
  const items = rows.map<typeof PrivateRelatedItem.Type>(
    ({ item, mail, canUnlink }) =>
      fromMail
        ? {
            ...item,
            id: item.reference.id,
            href: itemHref({ kind: item.kind, id: item.reference.id }),
            canUnlink,
          }
        : mailResult(mail, canUnlink),
  );
  return { origin: reference, canWrite, items };
};

const mailResult = (
  mail: NonNullable<ReturnType<typeof describeMailConversation>>,
  canUnlink = false,
): typeof PrivateRelatedItem.Type => ({
  ...mail,
  kind: "mail-conversation",
  id: mail.reference.conversationItemId,
  canUnlink,
});

const privateMailTargetRows = (
  db: D1Database,
  actor: WorkspaceActor,
  origin: ItemReference,
  { workspaceId, accessRevision }: Access,
  query: string,
) => {
  const scope = privateScope(actor, accessRevision, true, workspaceId);
  const fromMail = origin.source === "mail";
  return db
    .prepare(
      `${scope.sql}, requested(id, workspace_id, mailbox_id, message_id) AS (VALUES (?, ?, ?, ?)),
     pairs(account_id, mail_id, workspace_item_id) AS (
       SELECT w.account_id, ${fromMail ? "req.id, candidate.id" : "candidate.item_id, req.id"}
       FROM private_workspace w CROSS JOIN requested req
       ${
         fromMail
           ? "JOIN workspace_items candidate ON candidate.workspace_id = w.workspace_id"
           : "JOIN readable_conversations candidate ON candidate.account_id = w.account_id"
       }
       WHERE w.workspace_id = req.workspace_id
     ), choices AS (
       SELECT ${mailConversationFields}, w.workspace_id AS workspaceId,
         i.id AS itemId, i.kind, i.title, i.updated_at, 1 AS canUnlink,
         ${mailTimestamp} AS mail_updated_at
       ${eligibleEndpoints}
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
    );
};

export const privateRelationChoices = async (
  db: D1Database,
  actor: WorkspaceActor,
  { source, query }: typeof PrivateRelationChoices.Type,
  { workspaceId, accessRevision }: Access,
): Promise<readonly (typeof PrivateRelatedItem.Type)[]> => {
  const scope = privateScope(actor, accessRevision, false, workspaceId);
  const fromMail = source === "mail";
  const matches = (column: string) => `NOT EXISTS (
    SELECT 1 FROM json_each(?) WHERE instr(lower(${column}), lower(value)) = 0
  )`;
  const bindings = [
    ...scope.bindings,
    JSON.stringify(searchWords(query ?? "")),
  ];
  if (fromMail) {
    const { results } = await db
      .prepare(
        `${scope.sql}, choices AS (
        SELECT ${mailConversationFields}, ${mailTimestamp} AS timestamp
        FROM private_workspace w JOIN readable_conversations c ON c.account_id = w.account_id
        WHERE ${validItemId("c.item_id")} AND ${visibleConversation}
      )
      SELECT * FROM choices WHERE ${matches("subject")}
      ORDER BY timestamp DESC, conversationItemId LIMIT ${searchLimit}`,
      )
      .bind(...bindings)
      .all<MailConversationFields>();
    return results.flatMap((row) => {
      const mail = describeMailConversation(row);
      return mail ? [mailResult(mail)] : [];
    });
  }
  const { results } = await db
    .prepare(
      `${scope.sql}
      SELECT i.id, i.title, i.kind
      FROM private_workspace w ${workspaceEndpoint("i.id")}
      WHERE ${eligibleWorkspaceItem} AND ${matches("i.title")}
        AND EXISTS (SELECT 1 FROM mailboxes b WHERE b.owner_account_id = w.account_id
          AND ${mailboxAccess("b.id", "w.account_id")})
      ORDER BY i.updated_at DESC, i.id LIMIT ${searchLimit}`,
    )
    .bind(...bindings)
    .all<{ id: string; title: string; kind: ItemKind }>();
  return results.map((item) => ({
    ...item,
    reference: workspaceItemReference({ workspaceId, id: item.id }),
    href: itemHref(item),
    canUnlink: false,
  }));
};
