import type { D1Database } from "@cloudflare/workers-types";
import { Schema } from "effect";
import {
  ItemReference,
  workspaceItemReference,
} from "../item-reference-contract.ts";
import { ItemRelationEndpoints } from "../item-relations-contract.ts";
import { catalogItemsFormat } from "../item-sync-contract.ts";
import type { ItemKind } from "../items-contract.ts";
import { readableItemReference, validItemId } from "./items-store.ts";
import {
  describeMailConversation,
  mailConversationFields,
  ownedReadableConversations,
  visibleConversation,
  type MailConversationFields,
} from "./mail-conversation-items.ts";
import { itemReadSources, type WorkspaceActor } from "./workspace-access.ts";

const privateScope = (
  actor: WorkspaceActor,
  revision: string,
  write = false,
) => {
  const mail = ownedReadableConversations(actor, write ? "manage" : "read");
  return {
    sql: `${mail.sql}, private_workspace AS (
      SELECT w.account_id, w.workspace_id
      FROM (${itemReadSources}) r JOIN private_contact_workspaces w
        ON w.account_id = r.accountId AND w.workspace_id = r.workspaceId
      WHERE r.accessRevision = ? ${write ? "AND r.writable" : ""}
    )`,
    bindings: [...mail.bindings, revision],
  };
};

const eligibleEndpoints = `FROM pairs p
  JOIN private_workspace w ON w.account_id = p.account_id
  JOIN readable_conversations c ON c.account_id = p.account_id AND c.item_id = p.mail_id
  JOIN workspace_items i ON i.workspace_id = w.workspace_id AND i.id = p.workspace_item_id
  JOIN items a ON a.account_id = p.account_id AND a.id = i.id
    AND a.kind = i.kind AND a.revision = i.revision
  CROSS JOIN requested req
  WHERE ${visibleConversation} AND ${validItemId("c.item_id")}
    AND ${readableItemReference(catalogItemsFormat, true)}`;

type RelationRow = MailConversationFields & {
  workspaceId: string;
  itemId: string;
  kind: ItemKind;
  title: string;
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
      `${scope.sql}, requested(id, scope_id) AS (VALUES (?, ?)),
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
        i.id AS itemId, i.kind, i.title
      ${eligibleEndpoints} AND ${fromMail ? "c.mailbox_id" : "w.workspace_id"} = req.scope_id
      ORDER BY ${fromMail ? "i.title" : "subject"} COLLATE NOCASE, i.id, c.item_id`,
    )
    .bind(
      ...scope.bindings,
      ...(input.source === "mail"
        ? [input.conversationItemId, input.mailboxId]
        : [input.id, input.workspaceId]),
    )
    .all<RelationRow>();
  return results.flatMap((row) => {
    const mail = describeMailConversation(row);
    if (!mail) return [];
    const { workspaceId, itemId, title, kind } = row;
    return [
      {
        mail,
        item: {
          reference: workspaceItemReference({ workspaceId, id: itemId }),
          title,
          kind,
        },
      },
    ];
  });
};

// Internal only. The HTTP Related writers still admit workspace references.
export const setPrivateMailRelation = async (
  db: D1Database,
  actor: WorkspaceActor,
  endpoints: unknown,
  linked: boolean,
  accessRevision: string,
) => {
  if (!Schema.is(ItemRelationEndpoints)(endpoints)) return null;
  const { source, target } = endpoints;
  const [mail, item] =
    source.source === "mail" ? [source, target] : [target, source];
  if (mail.source !== "mail" || item.source !== "workspace") return null;
  if (item.id === mail.conversationItemId) return null;
  const scope = privateScope(actor, accessRevision, true);
  const withPair = `${scope.sql}, requested(mail_id, item_id, mailbox_id, workspace_id) AS (VALUES (?, ?, ?, ?)),
    pairs(account_id, mail_id, workspace_item_id) AS (
      SELECT w.account_id, req.mail_id, req.item_id FROM private_workspace w CROSS JOIN requested req
    ), allowed AS (
      SELECT p.account_id, min(p.mail_id, p.workspace_item_id) AS first_id,
        max(p.mail_id, p.workspace_item_id) AS second_id
      ${eligibleEndpoints} AND c.mailbox_id = req.mailbox_id AND w.workspace_id = req.workspace_id
    )`;
  const bindings = [
    ...scope.bindings,
    mail.conversationItemId,
    item.id,
    mail.mailboxId,
    item.workspaceId,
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
