import type { ItemSummary } from "./items-contract.ts";

export type DetailCollections = readonly ItemSummary["kind"][];

// The Related slot supplies the current item's direct links, in title order,
// from either the confirmed item index or the single-record HTTP fallback.
export const detailCollections = (
  items: readonly ItemSummary[],
  kinds: DetailCollections = [],
) => {
  const groups = new Map<ItemSummary["kind"] | null, ItemSummary[]>();
  for (const kind of kinds) groups.set(kind, []);
  const rest: ItemSummary[] = [];
  for (const item of items) (groups.get(item.kind) ?? rest).push(item);
  groups.set(null, rest);
  return Array.from(groups, ([kind, rows]) => ({ kind, rows }));
};
