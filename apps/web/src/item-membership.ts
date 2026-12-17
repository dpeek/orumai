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
const memberIndexes = new WeakMap<RelationMembers, ItemIndex>();

export const relationMembers = (
  index: ItemIndex | null,
  source: string | null | undefined,
  previous?: RelationMembers | null,
): RelationMembers | null => {
  if (!index || !source) return null;
  if (previous?.source === source && memberIndexes.get(previous) === index)
    return previous;
  const ids: Record<string, true> = {};
  if (index.items.some((item) => item.id === source)) {
    for (const { firstId, secondId } of index.relations) {
      if (firstId === source) ids[secondId] = true;
      if (secondId === source) ids[firstId] = true;
    }
  }
  const members = { source, version: index.version, ids };
  memberIndexes.set(members, index);
  return members;
};

export const matchesRelation = (
  id: string,
  source: string | null | undefined,
  members: RelationMembers | null | undefined,
) => !source || (members?.source === source && members.ids[id] === true);
