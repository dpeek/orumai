import { workspacePath } from "@orumai/core";
import { MailboxId } from "@orumai/core/mail-import";
import { Schema } from "effect";
import { MailMessageId } from "./inbox-contract.ts";
import { ItemId } from "./items-contract.ts";

export const searchPath = `${workspacePath}/search`;
export const searchApi = "/api/search";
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
