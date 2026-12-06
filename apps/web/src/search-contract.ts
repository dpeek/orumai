import { workspacePath } from "@orumai/core";
import { MailboxId } from "@orumai/core/mail-import";
import { Schema } from "effect";
import type { FileIndex } from "./files-contract.ts";
import { MailMessageId } from "./inbox-contract.ts";
import { ItemId } from "./items-contract.ts";
import type { Task, TaskSnapshot } from "./tasks-contract.ts";

export const searchPath = `${workspacePath}/search`;
export const searchApi = "/api/search";
export const searchExcludeFilesParam = "excludeFiles";
export const searchExcludeTasksParam = "excludeTasks";
export const searchLimit = 50;
export const searchQueryLimit = 200;
export const SearchType = Schema.Literals(["all", "files", "tasks", "mail"]);
export const SearchFilters = Schema.Struct({
  query: Schema.String.check(Schema.isMaxLength(searchQueryLimit)),
  type: SearchType,
  tagIds: Schema.Array(ItemId),
});
export type SearchFilters = typeof SearchFilters.Type;

const fields = { title: Schema.String, timestamp: Schema.Number };
export const SearchResult = Schema.Union([
  Schema.Struct({
    ...fields,
    kind: Schema.Literals(["file", "task"]),
    id: ItemId,
  }),
  Schema.Struct({
    ...fields,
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

// Stable sorting preserves the source order for ties: Files, Tasks, then Mail.
export const rankSearchResults = (results: readonly SearchResult[]) =>
  results.toSorted((a, b) => b.timestamp - a.timestamp).slice(0, searchLimit);

export const searchWords = (query: string) =>
  query.trim().split(/\s+/u).filter(Boolean);

// SQLite lower() folds ASCII letters only.
const sqliteLower = (value: string) =>
  value.replace(/[A-Z]/gu, (letter) => letter.toLowerCase());

const searchTitles = <Entry extends Pick<Task, "id" | "tagIds" | "updatedAt">>(
  entries: readonly Entry[],
  { query, tagIds }: SearchFilters,
  kind: "file" | "task",
  titleOf: (entry: Entry) => string,
): typeof SearchResponse.Type => {
  const words = searchWords(query).map(sqliteLower);
  const tags = new Set(tagIds);
  const matches =
    words.length || tags.size
      ? entries.filter((entry) => {
          if (tags.size && !entry.tagIds.some((id) => tags.has(id)))
            return false;
          const title = sqliteLower(titleOf(entry));
          return words.every((word) => title.includes(word));
        })
      : [];
  return {
    results: matches
      .sort(
        (a, b) =>
          b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
      )
      .slice(0, searchLimit)
      .map((entry) => ({
        kind,
        id: entry.id,
        title: titleOf(entry),
        timestamp: entry.updatedAt,
      })),
    mailIncomplete: false,
  };
};

export const searchFileIndex = (
  index: typeof FileIndex.Type,
  filters: SearchFilters,
) => searchTitles(index.files, filters, "file", ({ name }) => name);

export const searchTaskSnapshot = (
  snapshot: typeof TaskSnapshot.Type,
  filters: SearchFilters,
) => searchTitles(snapshot.tasks, filters, "task", ({ title }) => title);
