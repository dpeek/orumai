import { Schema } from "effect";
import { ItemId } from "./items-contract.ts";
import type { ItemIndex } from "./item-sync-contract.ts";

// Detail editors and row actions need the full set of neighbors, including
// rows past Search's result limit. Only the source ID belongs in a saved view.
export const RelationMembers = Schema.Struct({
  source: ItemId,
  version: Schema.Natural,
  ids: Schema.Record(ItemId, Schema.Literal(true)),
});
export type RelationMembers = typeof RelationMembers.Type;

export const relationMembers = (
  index: ItemIndex | null,
  source: string | null | undefined,
  previous?: RelationMembers | null,
): RelationMembers | null => {
  if (!index || !source) return null;
  if (previous?.source === source && previous.version === index.version)
    return previous;
  const ids: Record<string, true> = {};
  if (index.items.some((item) => item.id === source)) {
    for (const { firstId, secondId } of index.relations) {
      if (firstId === source) ids[secondId] = true;
      if (secondId === source) ids[firstId] = true;
    }
  }
  return { source, version: index.version, ids };
};

export const matchesRelation = (
  id: string,
  source: string | null | undefined,
  members: RelationMembers | null | undefined,
) => !source || (members?.source === source && members.ids[id] === true);
