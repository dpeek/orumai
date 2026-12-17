import { Schema } from "effect";
import { ItemReference } from "./item-reference-contract.ts";
import { ItemId, ItemSummary } from "./items-contract.ts";

export const itemRelationsApi = (id: string) =>
  `/api/items/${id}/relations` as const;
export const itemRelationApi = (id: string, targetId: string) =>
  `${itemRelationsApi(id)}/${targetId}` as const;
export const itemDependencyApi = (sourceId: string, targetId: string) =>
  `/api/items/${sourceId}/dependencies/${targetId}` as const;
export const itemRelationsChanged = "item-relations.changed";
export const taskDependenciesChanged = "task-dependencies.changed";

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
