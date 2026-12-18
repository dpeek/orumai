import { MailboxId } from "@orumai/core/mail-import";
import { Schema } from "effect";
import { MailMessageId } from "./inbox-contract.ts";
import { ItemId } from "./items-contract.ts";
import { WorkspaceId } from "./workspaces-contract.ts";

// The untagged shapes are used by saved filters and existing selection URLs.
export const WorkspaceItemRef = Schema.Struct({
  workspaceId: WorkspaceId,
  id: ItemId,
});
export type WorkspaceItemRef = typeof WorkspaceItemRef.Type;

export const workspaceItemKey = ({ workspaceId, id }: WorkspaceItemRef) =>
  `${workspaceId}/${id}`;

export const sameWorkspaceItem = Schema.toEquivalence(WorkspaceItemRef);

export const MailMessageSelection = Schema.Struct({
  mailboxId: MailboxId,
  id: MailMessageId,
});

export const WorkspaceItemReference = Schema.Struct({
  source: Schema.Literal("workspace"),
  ...WorkspaceItemRef.fields,
});
export type WorkspaceItemReference = typeof WorkspaceItemReference.Type;

export const MailConversationReference = Schema.Struct({
  source: Schema.Literal("mail"),
  mailboxId: MailboxId,
  conversationItemId: ItemId,
  messageId: Schema.optionalKey(MailMessageId),
});
export type MailConversationReference = typeof MailConversationReference.Type;

export const ItemReference = Schema.Union([
  WorkspaceItemReference,
  MailConversationReference,
]);
export type ItemReference = typeof ItemReference.Type;

export const workspaceItemReference = (
  ref: WorkspaceItemRef,
): WorkspaceItemReference => ({ ...ref, source: "workspace" });

export const sameItemReference = (a: ItemReference, b: ItemReference) =>
  a.source === "workspace"
    ? b.source === "workspace" && sameWorkspaceItem(a, b)
    : b.source === "mail" &&
      a.mailboxId === b.mailboxId &&
      a.conversationItemId === b.conversationItemId;
