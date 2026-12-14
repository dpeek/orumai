import { workspacePath } from "@orumai/core";
import { MailboxId } from "@orumai/core/mail-import";
import { Schema } from "effect";
import { MailMessageId } from "./inbox-contract.ts";
import {
  itemCatalog,
  itemKinds,
  ItemId,
  ItemSummary,
} from "./items-contract.ts";
import { compareBinary } from "./replica-records.ts";

export const searchPath = `${workspacePath}/search`;
export const searchApi = "/api/search";
export const searchExcludeFilesParam = "excludeFiles";
export const searchExcludeTasksParam = "excludeTasks";
export const searchLinkKindParam = "linkKind";
export const searchLimit = 50;
export const searchQueryLimit = 200;
export const publicSearchTypes = [
  "all",
  ...itemKinds.map((kind) => itemCatalog[kind].search),
  "mail",
] as const;
export const SearchType = Schema.Literals([...publicSearchTypes, "items"]);
export const SearchFilters = Schema.Struct({
  query: Schema.String.check(Schema.isMaxLength(searchQueryLimit)),
  type: SearchType,
  tagIds: Schema.Array(ItemId),
  relatedTo: Schema.optionalKey(ItemId),
  sort: Schema.optionalKey(Schema.Literals(["recent", "title"])),
});
export type SearchFilters = typeof SearchFilters.Type;

// The local replica and the server fallback accept the same sources.
export const searchKinds = (type: SearchFilters["type"]) =>
  itemKinds.filter(
    (kind) =>
      type === "all" || type === "items" || itemCatalog[kind].search === type,
  );

export const requested = ({ query, type, tagIds, relatedTo }: SearchFilters) =>
  Boolean(
    query.trim() ||
    tagIds.length ||
    relatedTo ||
    type === "items" ||
    itemKinds.some(
      (kind) => itemCatalog[kind].browse && itemCatalog[kind].search === type,
    ),
  );

export const ItemSearchResult = Schema.Struct({
  ...ItemSummary.fields,
  timestamp: Schema.Number,
});
export type ItemSearchResult = typeof ItemSearchResult.Type;
export const SearchResult = Schema.Union([
  ItemSearchResult,
  Schema.Struct({
    title: Schema.String,
    timestamp: Schema.Number,
    kind: Schema.Literal("mail"),
    id: MailMessageId,
    mailboxId: MailboxId,
  }),
]);
export type SearchResult = typeof SearchResult.Type;

export const SearchResponse = Schema.Struct({
  results: Schema.Array(SearchResult),
  mailIncomplete: Schema.Boolean,
});

// SQLite lower() and COLLATE NOCASE only fold ASCII letters.
export const sqliteLower = (value: string) =>
  value.replace(/[A-Z]/gu, (letter) => letter.toLowerCase());

export const compareItemTitles = (a: string, b: string) =>
  compareBinary(sqliteLower(a), sqliteLower(b));

export const compareTitles = (
  a: Pick<SearchResult, "title" | "id">,
  b: Pick<SearchResult, "title" | "id">,
) => compareItemTitles(a.title, b.title) || compareBinary(a.id, b.id);

// Stable sorting preserves the source order for date ties.
export const rankSearchResults = <Result extends SearchResult>(
  results: readonly Result[],
  sort: SearchFilters["sort"] = "recent",
) =>
  results
    .toSorted(
      sort === "title" ? compareTitles : (a, b) => b.timestamp - a.timestamp,
    )
    .slice(0, searchLimit);

export const searchWords = (query: string) =>
  query.trim().split(/\s+/u).filter(Boolean);
