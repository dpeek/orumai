import type { D1Database } from "@cloudflare/workers-types";
import { Schema } from "effect";
import { filesAccountHeader } from "../files-sync-contract.ts";
import {
  rankSearchResults,
  searchExcludeFilesParam,
  searchExcludeTasksParam,
  SearchFilters,
  searchLimit,
  searchWords,
  type SearchResponse,
  type SearchResult,
} from "../search-contract.ts";
import { privateHeaders } from "./api-response.ts";
import { mailIndexCoverage, searchIndexedMailSubjects } from "./mail-index.ts";
import { mailDatabase, readableMailboxes } from "./mailbox.ts";

const searchItems = async (
  db: D1Database,
  account: string,
  kind: "file" | "task",
  words: readonly string[],
  tagIds: readonly string[],
) => {
  const { results } = await db
    .prepare(
      `SELECT i.id, i.title, i.kind, i.updated_at AS timestamp
       FROM items i
       WHERE i.account_id = ?1 AND i.kind = ?2
         AND NOT EXISTS (
           SELECT 1 FROM json_each(?3) word
           WHERE instr(lower(i.title), lower(word.value)) = 0
         )
         ${
           tagIds.length
             ? `AND EXISTS (
                  SELECT 1 FROM item_tags tag
                  WHERE tag.account_id = i.account_id AND tag.item_id = i.id
                    AND tag.tag_id IN (SELECT value FROM json_each(?5))
                )`
             : ""
         }
       ORDER BY i.updated_at DESC, i.id DESC LIMIT ?4`,
    )
    .bind(
      account,
      kind,
      JSON.stringify(words),
      searchLimit,
      ...(tagIds.length ? [JSON.stringify(tagIds)] : []),
    )
    .all<Extract<SearchResult, { kind: "file" | "task" }>>();
  return results;
};

const searchMail = async (
  db: D1Database,
  account: string,
  words: readonly string[],
) => {
  const mailboxes = await readableMailboxes(db, account);
  return Promise.all(
    mailboxes.map(async ({ id: mailboxId }) => {
      const mailbox = mailDatabase(db, mailboxId, account);
      // Check coverage first so a concurrent backfill cannot overstate it.
      const coverage = await mailIndexCoverage(mailbox);
      const rows = await searchIndexedMailSubjects(mailbox, words, searchLimit);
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
  { query, type, tagIds }: SearchFilters,
  {
    excludeFiles,
    excludeTasks,
  }: { excludeFiles: boolean; excludeTasks: boolean },
): Promise<typeof SearchResponse.Type> => {
  const words = searchWords(query);
  if (!words.length && !tagIds.length)
    return { results: [], mailIncomplete: false };

  const [files, tasks, mail] = await Promise.all([
    (type === "all" && !excludeFiles) || type === "files"
      ? searchItems(db, account, "file", words, tagIds)
      : [],
    (type === "all" && !excludeTasks) || type === "tasks"
      ? searchItems(db, account, "task", words, tagIds)
      : [],
    words.length && !tagIds.length && (type === "all" || type === "mail")
      ? searchMail(db, account, words)
      : [],
  ]);
  return {
    results: rankSearchResults([
      ...files,
      ...tasks,
      ...mail.flatMap(({ results }) => results),
    ]),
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
    const expectedAccount = request.headers.get(filesAccountHeader);
    if (expectedAccount !== null && expectedAccount !== session.subjectId)
      return reply({ error: "Request not allowed" }, 403);
    const filters = {
      query: params.get("q") ?? "",
      type: params.get("type") ?? "all",
      tagIds: params.getAll("tag"),
    };
    if (!Schema.is(SearchFilters)(filters))
      return reply({ error: "Invalid search filters" }, 400);
    return reply(
      await search(db, session.subjectId, filters, {
        excludeFiles: params.get(searchExcludeFilesParam) === "1",
        excludeTasks: params.get(searchExcludeTasksParam) === "1",
      }),
    );
  } catch {
    return reply({ error: "Search is unavailable. Try again." }, 503);
  }
};
