import { Schema } from "effect";
import { itemsAccountHeader, type ItemIndex } from "./item-sync-contract.ts";
import { matchesRelation, relationMembers } from "./item-membership.ts";
import type { ItemSummary } from "./items-contract.ts";
import { compareBinary } from "./replica-records.ts";
import {
  requested,
  compareTitles,
  type ItemSearchResult,
  searchApi,
  type SearchFilters,
  searchLinkKindParam,
  searchLimit,
  searchKinds,
  SearchResponse,
  searchWords,
  sqliteLower,
} from "./search-contract.ts";

export type ItemQuery = {
  query?: string;
  kind?: ItemSummary["kind"];
  tagIds?: readonly string[];
  relatedTo?: string;
  excludeIds?: readonly string[];
  sort?: "recent" | "title";
  limit?: number;
};

export const queryItemIndex = (
  index: ItemIndex,
  {
    query = "",
    kind,
    tagIds,
    relatedTo,
    excludeIds,
    sort = "recent",
    limit,
  }: ItemQuery = {},
): ItemSearchResult[] => {
  const words = searchWords(query).map(sqliteLower);
  const tags = new Set(tagIds);
  const excluded = new Set(excludeIds);
  const related = relationMembers(index, relatedTo);
  const matches = index.items.filter((item) => {
    if (kind && item.kind !== kind) return false;
    if (excluded.has(item.id) || !matchesRelation(item.id, relatedTo, related))
      return false;
    if (tags.size && !item.tagIds.some((id) => tags.has(id))) return false;
    if (!words.length) return true;
    const title = sqliteLower(item.title);
    return words.every((word) => title.includes(word));
  });
  // Search breaks timestamp ties by kind (files first), then descending ID.
  matches.sort(
    sort === "title"
      ? compareTitles
      : (a, b) =>
          b.updatedAt - a.updatedAt ||
          compareBinary(a.kind, b.kind) ||
          compareBinary(b.id, a.id),
  );
  return matches.slice(0, limit).map(({ kind, id, title, updatedAt }) => ({
    kind,
    id,
    title,
    timestamp: updatedAt,
  }));
};

export const relatedItems = (index: ItemIndex, id: string): ItemSummary[] =>
  queryItemIndex(index, { relatedTo: id, sort: "title" }).map(
    ({ kind, id, title }) => ({ kind, id, title }),
  );

export const searchItemIndex = (index: ItemIndex, filters: SearchFilters) => {
  const kinds = searchKinds(filters.type);
  if (!kinds.length || !requested(filters)) return [];
  return queryItemIndex(index, {
    ...filters,
    kind: kinds.length === 1 ? kinds[0] : undefined,
    limit: searchLimit,
  });
};

export class ItemQuerySessionExpired extends Error {}

export const queryItems = async ({
  accountId,
  sourceId,
  kind,
  query,
  index,
  excludeIds,
  signal,
}: {
  accountId: string;
  sourceId: string;
  kind?: ItemSummary["kind"] | null;
  query: string;
  index: ItemIndex | null;
  excludeIds: readonly string[];
  signal: AbortSignal;
}): Promise<readonly ItemSearchResult[]> => {
  signal.throwIfAborted();
  const excluded = [sourceId, ...excludeIds];
  if (index)
    return queryItemIndex(index, {
      query,
      kind: kind ?? undefined,
      excludeIds: excluded,
      limit: searchLimit,
    });
  const params = new URLSearchParams({
    q: query,
    type: "items",
    linkFrom: sourceId,
  });
  if (kind) params.set(searchLinkKindParam, kind);
  const response = await fetch(`${searchApi}?${params}`, {
    signal,
    cache: "no-store",
    headers: { [itemsAccountHeader]: accountId },
  });
  if (response.status === 401 || response.status === 403)
    throw new ItemQuerySessionExpired();
  if (!response.ok) throw new Error("Item search failed");
  const { results } = Schema.decodeUnknownSync(SearchResponse)(
    await response.json(),
  );
  const ids = new Set(excluded);
  return results.filter(
    (item): item is ItemSearchResult =>
      item.kind !== "mail" &&
      (!kind || item.kind === kind) &&
      !ids.has(item.id),
  );
};
