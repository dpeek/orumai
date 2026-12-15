import type { D1Database } from "@cloudflare/workers-types";
import { Schema } from "effect";
import { filesAccountHeader } from "../files-contract.ts";
import { itemsAccountHeader } from "../item-sync-contract.ts";
import { ItemId, ItemSummary } from "../items-contract.ts";
import {
  type ItemSearchResult,
  rankSearchResults,
  requested,
  searchExcludeFilesParam,
  searchExcludeTasksParam,
  searchLinkKindParam,
  SearchFilters,
  searchLimit,
  searchKinds,
  searchWords,
  type SearchResponse,
} from "../search-contract.ts";
import { privateHeaders } from "./api-response.ts";
import { visibleItem } from "./items-store.ts";
import { initialSoup } from "./soup-scope.ts";
import { mailIndexCoverage, searchIndexedMailSubjects } from "./mail-index.ts";
import { mailDatabase, readableMailboxes } from "./mailbox.ts";

const searchItems = async (
  db: D1Database,
  account: string,
  kinds: readonly ItemSearchResult["kind"][],
  words: readonly string[],
  tagIds: readonly string[],
  relation: { id: string; linked: boolean } | null,
  sort: SearchFilters["sort"],
) => {
  const { results } = await db
    .prepare(
      `WITH ${initialSoup("items", "item_tags", "item_relations", "links")}
       SELECT i.id, i.title, i.kind, i.updated_at AS timestamp
       FROM items i
       WHERE i.account_id = ?1 AND i.kind IN (SELECT value FROM json_each(?2)) AND ${visibleItem}
         AND NOT EXISTS (
           SELECT 1 FROM json_each(?3) word
           WHERE instr(lower(i.title), lower(word.value)) = 0
         )
         AND (?5 IS NULL OR EXISTS (
           SELECT 1 FROM item_tags tag
           WHERE tag.account_id = i.account_id AND tag.item_id = i.id
             AND tag.tag_id IN (SELECT value FROM json_each(?5))
         ))
         ${
           relation
             ? `AND EXISTS (
                  SELECT 1 FROM items i
                  WHERE i.account_id = ?1 AND i.id = ?6 AND ${visibleItem}
                )
                AND i.id <> ?6 AND i.id ${relation.linked ? "IN" : "NOT IN"} (
                  SELECT second_id FROM item_relations WHERE account_id = ?1 AND first_id = ?6
                  UNION ALL
                  SELECT first_id FROM item_relations WHERE account_id = ?1 AND second_id = ?6
                )`
             : ""
         }
       ORDER BY ${sort === "title" ? "i.title COLLATE NOCASE, i.id" : "i.updated_at DESC, i.kind, i.id DESC"} LIMIT ?4`,
    )
    .bind(
      account,
      JSON.stringify(kinds),
      JSON.stringify(words),
      searchLimit,
      tagIds.length ? JSON.stringify(tagIds) : null,
      ...(relation ? [relation.id] : []),
    )
    .all<ItemSearchResult>();
  return results;
};

const searchMail = async (
  db: D1Database,
  account: string,
  words: readonly string[],
  sort: SearchFilters["sort"],
) => {
  const mailboxes = await readableMailboxes(db, account);
  return Promise.all(
    mailboxes.map(async ({ id: mailboxId }) => {
      const mailbox = mailDatabase(db, mailboxId, account);
      // Check coverage first so a concurrent backfill cannot overstate it.
      const coverage = await mailIndexCoverage(mailbox);
      const rows = await searchIndexedMailSubjects(
        mailbox,
        words,
        searchLimit,
        sort,
      );
      return {
        incomplete: coverage === "incomplete",
        results: rows.map(({ subject, ...row }) => ({
          ...row,
          kind: "mail" as const,
          title: subject,
          mailboxId,
        })),
      };
    }),
  );
};

const search = async (
  db: D1Database,
  account: string,
  filters: SearchFilters,
  {
    excludeFiles,
    excludeTasks,
    linkFrom,
    linkKind,
  }: {
    excludeFiles: boolean;
    excludeTasks: boolean;
    linkFrom: string | null;
    linkKind: ItemSummary["kind"] | null;
  },
): Promise<typeof SearchResponse.Type> => {
  if (!requested(filters)) return { results: [], mailIncomplete: false };

  const { query, type, tagIds, sort, relatedTo } = filters;
  const words = searchWords(query);
  const source = relatedTo ?? linkFrom;
  const relation =
    source === null ? null : { id: source, linked: relatedTo !== undefined };
  const mixedItems = type === "all" || type === "items";
  const kinds = searchKinds(type).filter(
    (kind) =>
      (!linkKind || linkKind === kind) &&
      !(
        mixedItems &&
        ((kind === "file" && excludeFiles) || (kind === "task" && excludeTasks))
      ),
  );
  const [items, mail] = await Promise.all([
    kinds.length
      ? searchItems(db, account, kinds, words, tagIds, relation, sort)
      : [],
    !relation &&
    words.length &&
    !tagIds.length &&
    (type === "all" || type === "mail")
      ? searchMail(db, account, words, sort)
      : [],
  ]);
  return {
    results: rankSearchResults(
      [...items, ...mail.flatMap(({ results }) => results)],
      sort,
    ),
    mailIncomplete: mail.some(({ incomplete }) => incomplete),
  };
};

export const searchResponse = async (
  db: D1Database,
  params: URLSearchParams,
  request: Request,
  verifySession: () => Promise<{ subjectId: string } | null>,
) => {
  const reply = (body: unknown, status = 200) =>
    Response.json(body, { status, headers: privateHeaders });
  if (request.method !== "GET")
    return reply({ error: "Method not allowed" }, 405);
  try {
    const session = await verifySession();
    if (!session) return reply({ error: "Sign in required" }, 401);
    for (const header of [itemsAccountHeader, filesAccountHeader]) {
      const expected = request.headers.get(header);
      if (expected !== null && expected !== session.subjectId)
        return reply({ error: "Request not allowed" }, 403);
    }
    const related = params.getAll("relatedTo");
    const filters = {
      query: params.get("q") ?? "",
      type: params.get("type") ?? "all",
      tagIds: params.getAll("tag"),
      sort: params.get("sort") ?? "recent",
      ...(related.length ? { relatedTo: related[0]! } : {}),
    };
    const linkFrom = params.get("linkFrom");
    const linkKind = params.get(searchLinkKindParam);
    if (
      !Schema.is(SearchFilters)(filters) ||
      related.length > 1 ||
      (linkKind !== null &&
        (linkFrom === null ||
          params.getAll(searchLinkKindParam).length !== 1 ||
          !Schema.is(ItemSummary.fields.kind)(linkKind))) ||
      (related.length && (linkFrom !== null || filters.type === "mail")) ||
      (linkFrom !== null &&
        (filters.type !== "items" || !Schema.is(ItemId)(linkFrom)))
    )
      return reply({ error: "Invalid search filters" }, 400);
    return reply(
      await search(db, session.subjectId, filters, {
        excludeFiles: params.get(searchExcludeFilesParam) === "1",
        excludeTasks: params.get(searchExcludeTasksParam) === "1",
        linkFrom,
        linkKind,
      }),
    );
  } catch {
    return reply({ error: "Search is unavailable. Try again." }, 503);
  }
};
