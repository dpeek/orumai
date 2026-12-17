import { Schema } from "effect";
import {
  ItemReference,
  MailMessageSelection,
  WorkspaceItemReference,
} from "./item-reference-contract.ts";
import { ItemId, ItemSummary } from "./items-contract.ts";
import { searchQueryLimit } from "./search-contract.ts";

export const itemRelationsApi = (id: string) =>
  `/api/items/${id}/relations` as const;
export const itemRelationApi = (id: string, targetId: string) =>
  `${itemRelationsApi(id)}/${targetId}` as const;
export const itemDependencyApi = (sourceId: string, targetId: string) =>
  `/api/items/${sourceId}/dependencies/${targetId}` as const;
export const itemRelationsChanged = "item-relations.changed";
export const taskDependenciesChanged = "task-dependencies.changed";
export const privateMailRelationsApi = "/api/items/private-mail-relations";
export const privateMailRelationsChanged = "private-mail-relations.changed";

export const PrivateRelationOrigin = Schema.Union([
  WorkspaceItemReference,
  Schema.Struct({
    source: Schema.Literal("mail"),
    ...MailMessageSelection.fields,
  }),
]);
export type PrivateRelationOrigin = typeof PrivateRelationOrigin.Type;

export const PrivateRelationQuery = Schema.Struct({
  origin: PrivateRelationOrigin,
  query: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(searchQueryLimit)),
  ),
});

export const PrivateRelatedItem = Schema.Struct({
  id: ItemId,
  kind: Schema.Literals(["task", "mail-conversation"]),
  title: Schema.String,
  href: Schema.String,
  reference: ItemReference,
  canUnlink: Schema.Boolean,
});

export const PrivateRelatedItems = Schema.Struct({
  origin: ItemReference,
  canWrite: Schema.Boolean,
  items: Schema.Array(PrivateRelatedItem),
});

export const ItemRelations = Schema.Array(ItemSummary);
export type ItemRelations = typeof ItemRelations.Type;

export const ItemRelationEndpoints = Schema.Struct({
  source: ItemReference,
  target: ItemReference,
});
export type ItemRelationEndpoints = typeof ItemRelationEndpoints.Type;

// A dependency points from the task that needs work done to its prerequisite.
export const ItemEdge = Schema.Struct({
  kind: Schema.Literal("dependency"),
  sourceId: ItemId,
  targetId: ItemId,
});
export type ItemEdge = typeof ItemEdge.Type;
