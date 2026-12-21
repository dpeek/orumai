import type { D1Database } from "@cloudflare/workers-types";
import { Schema } from "effect";
import type { ItemReference } from "../item-reference-contract.ts";
import { filesAccountHeader } from "../files-contract.ts";
import {
  readyTaskStatus,
  releasedDependencyStatus,
} from "../item-relationships.ts";
import {
  catalogItemsFormat,
  itemsAccessChangedStatus,
  itemsAccessHeader,
  itemsAcceptFormatHeader,
  itemsAccountHeader,
  itemReadFormat,
  parseItemCursor,
  readableItemKinds,
} from "../item-sync-contract.ts";
import {
  itemCatalog,
  ItemId,
  type ItemKind,
  ItemSummary,
} from "../items-contract.ts";
import {
  type ItemSearchResult,
  itemSearchRules,
  rankSearchResults,
  requested,
  searchExcludeFilesParam,
  searchExcludeTasksParam,
  searchIncludesMail,
  searchLinkKindParam,
  mailResultsOnly,
  type SearchFilters,
  searchLimit,
  searchPageTotals,
  searchPageWindow,
  SearchRequest,
  type PrivateRelationSearch,
  type SearchResponse,
  type SearchWorkspace,
} from "../search-contract.ts";
import { WorkspaceId } from "../workspaces-contract.ts";
import { privateHeaders } from "./api-response.ts";
import { readableItemReference, validItemId } from "./items-store.ts";
import { privateMailMatches } from "./private-mail-relations.ts";
import { titleWordsSql, searchOrderSql } from "./search-sql.ts";
import { initialSoup, initialWorkspace } from "./soup-scope.ts";
import {
  mailIndexCoverage,
  mailSearchCorrespondent,
  mailSearchCounts,
  mailSearchPeopleColumns,
  type MailSearchPeople,
  newestMatchingMailSubject,
  searchIndexedMailSubjects,
} from "./mail-index.ts";
import { mailboxAccess, mailDatabase, readableMailboxes } from "./mailbox.ts";
import {
  searchItemMetadata,
  searchItemMetadataColumn,
} from "./search-item-metadata.ts";
import {
  readableWorkspaceIndexes,
  type WorkspaceActor,
} from "./workspace-access.ts";

// Check for missing rows in both directions before reporting complete results.
// View definitions live in saved_views and are checked by readableItem.
const workspaceProjections = {
  contact: { table: "workspace_contact_sources", key: "id" },
  task: { table: "workspace_tasks", key: "item_id" },
  file: { table: "workspace_files", key: "item_id" },
  project: { table: "workspace_task_projects", key: "id" },
  link: { table: "workspace_links", key: "id" },
  tag: { table: "workspace_tags", key: "id" },
  view: null,
} as const satisfies Record<
  ItemKind,
  { table: `workspace_${string}`; key: "id" | "item_id" } | null
>;

const searchItems = async (
  db: D1Database,
  account: string,
  kinds: readonly ItemSearchResult["kind"][],
  words: readonly string[],
  tagIds: readonly string[],
  relation: { id: string; linked: boolean } | null,
  sort: SearchFilters["sort"],
  format: string | null | undefined,
) => {
  const visible = readableItemReference(format);
  // Resolve the relationship source once by ID before searching candidates.
  // Nesting a second visibility check in the page filter exceeds D1's limit.
  const source = relation
    ? `(SELECT 1 FROM items i
        WHERE i.account_id = ?1 AND i.id = ?6 AND ${visible}
          ${relation.linked ? "" : "AND i.kind <> 'contact'"}
        LIMIT 1) CROSS JOIN`
    : "";
  const order =
    sort === "title"
      ? "title COLLATE NOCASE, id"
      : "timestamp DESC, kind, id DESC";
  const { results } = await db
    .prepare(
      `WITH ${initialSoup("items", "item_tags", "item_relations", "links")},
       page AS MATERIALIZED (
       SELECT i.id, i.title, i.kind, i.updated_at AS timestamp
       FROM ${source} items i
       WHERE i.account_id = ?1 AND i.kind IN (SELECT value FROM json_each(?2)) AND ${visible}
         AND ${titleWordsSql("i.title", "?3")}
         AND (?5 IS NULL OR EXISTS (
           SELECT 1 FROM item_tags tag
           WHERE tag.account_id = i.account_id AND tag.item_id = i.id
             AND tag.tag_id IN (SELECT value FROM json_each(?5))
         ))
         ${
           relation
             ? `AND i.id <> ?6 AND i.id ${relation.linked ? "IN" : "NOT IN"} (
                  SELECT second_id FROM item_relations WHERE account_id = ?1 AND first_id = ?6
                  UNION ALL
                  SELECT first_id FROM item_relations WHERE account_id = ?1 AND second_id = ?6
                )`
             : ""
         }
       ORDER BY ${order} LIMIT ?4)
       SELECT page.*, ${searchItemMetadataColumn(`(${initialWorkspace})`)}
       FROM page ORDER BY ${order}`,
    )
    .bind(
      account,
      JSON.stringify(kinds),
      JSON.stringify(words),
      searchLimit,
      tagIds.length ? JSON.stringify(tagIds) : null,
      ...(relation ? [relation.id] : []),
    )
    .all<Omit<ItemSearchResult, "metadata"> & { metadata: string | null }>();
  return results.map(({ metadata, ...item }) => ({
    ...item,
    ...searchItemMetadata(metadata),
  }));
};

const searchMail = async (
  db: D1Database,
  account: string,
  words: readonly string[],
  sort: "title" | "recent" | undefined,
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
        results: rows.map(
          ({ subject, id, timestamp, threadId, ...people }) => ({
            id,
            timestamp,
            kind: "mail" as const,
            title: subject,
            mailboxId,
            threadId,
            ...mailSearchCorrespondent(people),
          }),
        ),
      };
    }),
  );
};

const search = async (
  db: D1Database,
  account: string,
  filters: SearchRequest,
  {
    excludeFiles,
    excludeTasks,
    linkFrom,
    linkKind,
    format,
  }: {
    excludeFiles: boolean;
    excludeTasks: boolean;
    linkFrom: string | null;
    linkKind: ItemSummary["kind"] | null;
    format: string | null | undefined;
  },
): Promise<typeof SearchResponse.Type> => {
  if (!requested(filters)) return { results: [], mailIncomplete: false };

  const { sort } = filters;
  const { kinds, words, legacyTags, relation, relationship } = itemSearchRules(
    filters,
    {
      allowed: readableItemKinds(format).filter(
        (kind) => !linkFrom || kind !== "contact",
      ),
      excludeFiles,
      excludeTasks,
      linkFrom,
      linkKind,
    },
  );
  const [items, mail] = await Promise.all([
    kinds.length
      ? searchItems(
          db,
          account,
          kinds,
          words,
          legacyTags,
          relation && { id: relation.id, linked: relationship !== "unlinked" },
          sort,
          format,
        )
      : [],
    !relation && words.length && searchIncludesMail(filters)
      ? searchMail(db, account, words, sort === "title" ? sort : "recent")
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

class SearchAccessChanged extends Error {}

type SearchOptions = Parameters<typeof search>[3];

const aggregateSearch = async (
  db: D1Database,
  actor: WorkspaceActor,
  filters: SearchRequest,
  options: SearchOptions,
  offset: number,
  access: ReturnType<typeof parseItemCursor> | undefined,
  privateReference?: ItemReference,
  includePrevious = false,
): Promise<typeof SearchResponse.Type> => {
  const {
    workspaceIds,
    requiredWorkspaces,
    tags,
    legacyTags,
    projects,
    relation,
    relationship,
    ready,
    kinds,
    coverageKinds,
    words,
  } = itemSearchRules(filters, {
    ...options,
    allowed: readableItemKinds(options.format),
    privateRelation: !!privateReference,
  });
  const { sort } = filters;
  const scope = readableWorkspaceIndexes(actor);
  const withScope = `WITH readable AS (${scope.sql})`;
  const metadata = db
    .prepare(
      `${withScope} SELECT id, name, initial, accessRevision FROM readable ORDER BY name COLLATE NOCASE, id`,
    )
    .bind(...scope.bindings);
  const selected = workspaceIds.length ? JSON.stringify(workspaceIds) : null;
  const latestMail = newestMatchingMailSubject(
    words.length ? "a.words" : undefined,
  );
  const visible = readableItemReference(options.format, true);
  const searchMailAllowed =
    !privateReference &&
    !workspaceIds.length &&
    !options.linkFrom &&
    searchIncludesMail(filters);
  const privateMatches =
    privateReference &&
    access &&
    privateMailMatches(
      actor,
      privateReference,
      access.accessRevision,
      access.workspaceId,
    );
  // Look up the related item by key and join it once per workspace. Nesting
  // its visibility checks in the relationship filters exceeds D1's depth limit.
  const withRelation = `${withScope},
    ${privateMatches ? `private_related AS (${privateMatches.sql} SELECT * FROM private_matches),` : ""}

    args AS (SELECT ? AS selected, ? AS kinds, ? AS words, ? AS tags, ? AS legacyTags,
      ? AS projects, ? AS relatedWorkspace, ? AS relatedId, ? AS linked, ? AS ready,
      ? AS referencesJson),
    relation_sources AS (
      SELECT w.id, i.kind FROM args a CROSS JOIN readable w
      JOIN workspace_items i ON i.workspace_id = w.id AND i.id = a.relatedId
      WHERE a.relatedId IS NOT NULL AND ${visible}
        AND (w.id = a.relatedWorkspace OR (a.relatedWorkspace IS NULL AND w.initial))
        AND (a.linked OR w.writable)
    )`;
  const authorizedFilters = `NOT EXISTS (
    SELECT 1 FROM json_each(a.referencesJson)
    WHERE value NOT IN (SELECT id FROM readable)
  )`;
  // Task results use the same direct relationships in Tasks and mixed Search.
  // The link picker still checks only explicitly linked items.
  const taskRelationships =
    relationship === "tasks" && kinds.includes("task")
      ? `UNION ALL
            SELECT 1 FROM workspace_item_edges e
            WHERE i.kind = 'task' AND source.kind = 'task'
              AND e.workspace_id = w.id AND e.kind = 'dependency'
              AND ((e.source_id = i.id AND e.target_id = a.relatedId)
                OR (e.target_id = i.id AND e.source_id = a.relatedId))
            UNION ALL
            SELECT 1 FROM workspace_tasks t
            WHERE i.kind = 'task' AND source.kind = 'project'
              AND t.workspace_id = w.id AND t.item_id = i.id AND t.project_id = a.relatedId
            UNION ALL
            SELECT 1 FROM workspace_item_tags tag
            WHERE i.kind = 'task' AND source.kind = 'tag'
              AND tag.workspace_id = w.id AND tag.item_id = i.id AND tag.tag_id = a.relatedId`
      : "";
  const matching = `${withRelation},
    matched AS (
      ${
        privateReference?.source === "workspace"
          ? `
      SELECT m.id, m.subject AS title, 'mail' AS kind,
        m.timestamp, NULL AS workspaceId, 'Mail' AS workspaceName, p.mailboxId, m.thread_id AS threadId
      FROM private_related p
      JOIN mail_index_messages m ON m.mailbox_id = p.mailboxId AND m.thread_id = p.threadId
      CROSS JOIN args a
      WHERE (a.selected IS NULL OR p.workspaceId IN (SELECT value FROM json_each(a.selected)))
        AND ${authorizedFilters}
        AND m.deleted = 0 AND ${latestMail}
        AND ${searchIncludesMail({ ...filters, type: "mail" }) ? "1" : "0"}
      `
          : `
      SELECT i.id, i.title, i.kind, i.updated_at AS timestamp,
        w.id AS workspaceId, w.name AS workspaceName, NULL AS mailboxId, NULL AS threadId
      FROM readable w JOIN workspace_items i ON i.workspace_id = w.id
      CROSS JOIN args a
      LEFT JOIN relation_sources source ON source.id = w.id
      WHERE (a.selected IS NULL OR w.id IN (SELECT value FROM json_each(a.selected)))
        AND ${authorizedFilters}
        AND i.kind IN (SELECT value FROM json_each(a.kinds))
        AND ${
          privateReference
            ? `EXISTS (
          SELECT 1 FROM private_related p WHERE p.workspaceId = w.id AND p.itemId = i.id
        )`
            : visible
        }
        AND ${titleWordsSql("i.title", "a.words")}
        AND ((a.tags IS NULL AND a.legacyTags IS NULL) OR EXISTS (
          SELECT 1 FROM workspace_item_tags tag
          JOIN workspace_tags t ON t.workspace_id = tag.workspace_id AND t.id = tag.tag_id
          WHERE tag.workspace_id = w.id AND tag.item_id = i.id AND (
            (w.initial AND tag.tag_id IN (SELECT value FROM json_each(a.legacyTags))) OR
            EXISTS (SELECT 1 FROM json_each(a.tags) ref
              WHERE json_extract(ref.value, '$.workspaceId') = w.id
                AND json_extract(ref.value, '$.id') = tag.tag_id)
          )
        ))
        AND ((a.projects IS NULL AND NOT a.ready) OR EXISTS (
          SELECT 1 FROM workspace_tasks t
          WHERE t.workspace_id = w.id AND t.item_id = i.id
            AND (a.projects IS NULL OR EXISTS (
              SELECT 1 FROM workspace_task_projects p JOIN json_each(a.projects) ref
              WHERE p.workspace_id = w.id AND p.id = t.project_id
                AND json_extract(ref.value, '$.workspaceId') = w.id
                AND json_extract(ref.value, '$.id') = p.id
            ))
            AND (NOT a.ready OR (
              t.status = '${readyTaskStatus}' AND NOT EXISTS (
                WITH RECURSIVE prerequisites(id) AS (
                  SELECT e.target_id FROM workspace_item_edges e
                  WHERE e.workspace_id = w.id AND e.source_id = i.id AND e.kind = 'dependency'
                  UNION
                  SELECT e.target_id FROM prerequisites p JOIN workspace_item_edges e
                    ON e.workspace_id = w.id AND e.source_id = p.id AND e.kind = 'dependency'
                )
                SELECT 1 FROM prerequisites p LEFT JOIN workspace_tasks required
                  ON required.workspace_id = w.id AND required.item_id = p.id
                WHERE required.status IS NOT '${releasedDependencyStatus}'
              )
            ))
        ))
        AND (a.relatedId IS NULL OR (
          source.id IS NOT NULL
          AND i.id <> a.relatedId
          AND a.linked = EXISTS (
            SELECT 1 FROM workspace_item_relations r WHERE r.workspace_id = w.id
              AND r.first_id = min(i.id, a.relatedId)
              AND r.second_id = max(i.id, a.relatedId)
            ${taskRelationships}
          )
        ))
      `
      }
    )`;
  const json = (values: readonly unknown[]) =>
    values.length ? JSON.stringify(values) : null;
  const bindings = [
    ...scope.bindings,
    ...(privateMatches ? privateMatches.bindings : []),
    selected,
    json(kinds),
    JSON.stringify(words),
    json(tags),
    json(legacyTags),
    json(projects),
    relation?.workspaceId ?? null,
    relation?.id ?? null,
    relationship !== "unlinked" ? 1 : 0,
    ready ? 1 : 0,
    json(requiredWorkspaces),
  ];
  // Page the combined sources in D1 so later pages never fetch the preceding
  // conversations from each mailbox into the Worker. The first scope binding
  // is the signed-in account ID.
  const pageRows = searchMailAllowed
    ? `${kinds.length ? "SELECT * FROM matched UNION ALL" : ""}
       SELECT m.id, m.subject AS title, 'mail' AS kind, m.timestamp,
         NULL AS workspaceId, 'Mail' AS workspaceName, m.mailbox_id AS mailboxId, m.thread_id AS threadId
       FROM mail_index_messages m CROSS JOIN args a
       WHERE m.mailbox_id IN (SELECT b.id FROM mailboxes b WHERE ${mailboxAccess("b.id", "?1")})
         AND m.deleted = 0 AND ${latestMail}`
    : "SELECT * FROM matched";
  const order = searchOrderSql(sort);
  const withMailPeople =
    searchMailAllowed || privateReference?.source === "workspace";
  const window = searchPageWindow(offset, includePrevious);
  const sourceGaps = coverageKinds.flatMap((kind) => {
    const source = workspaceProjections[kind];
    if (!source) return [];
    const { table, key } = source;
    return [
      `EXISTS (
      SELECT 1 FROM ${table} s WHERE s.workspace_id = w.id AND ${validItemId(`s.${key}`)}
      AND NOT EXISTS (SELECT 1 FROM workspace_items i
        WHERE i.workspace_id = s.workspace_id AND i.id = s.${key} AND i.kind = '${kind}')
    ) OR EXISTS (
      SELECT 1 FROM workspace_items i WHERE i.workspace_id = w.id AND i.kind = '${kind}'
        AND ${validItemId("i.id")}
        AND NOT EXISTS (SELECT 1 FROM ${table} s WHERE s.workspace_id = w.id AND s.${key} = i.id)
    )`,
    ];
  });
  const [catalog, page, counts, coverage, mail] = await db.batch([
    metadata,
    db
      .prepare(
        `${matching},
        page AS MATERIALIZED (${pageRows} ORDER BY ${order} LIMIT ? OFFSET ?)
        SELECT page.*, ${searchItemMetadataColumn("page.workspaceId")}
          ${withMailPeople ? `, ${mailSearchPeopleColumns}` : ""}
        FROM page
        ${withMailPeople ? "LEFT JOIN mail_index_messages m ON m.mailbox_id = page.mailboxId AND m.id = page.id" : ""}
        ORDER BY ${order}`,
      )
      .bind(...bindings, window.size, window.start),
    db
      .prepare(
        `${matching} SELECT workspaceId, count(*) AS count FROM matched GROUP BY workspaceId`,
      )
      .bind(...bindings),
    db
      .prepare(
        privateReference
          ? "SELECT 1 WHERE false"
          : `${withRelation}, coverage AS (SELECT ? AS kinds)
       SELECT 1 FROM readable w CROSS JOIN args a
       LEFT JOIN relation_sources source ON source.id = w.id
       WHERE (a.selected IS NULL OR w.id IN (SELECT value FROM json_each(a.selected)))
       AND (a.relatedId IS NULL OR source.id IS NOT NULL)
       AND ${authorizedFilters}
       AND (
         (a.tags IS NULL AND a.legacyTags IS NULL) OR
         (w.initial AND a.legacyTags IS NOT NULL) OR
         EXISTS (SELECT 1 FROM json_each(a.tags) ref WHERE json_extract(ref.value, '$.workspaceId') = w.id)
       )
       AND (a.projects IS NULL OR EXISTS (
         SELECT 1 FROM json_each(a.projects) ref WHERE json_extract(ref.value, '$.workspaceId') = w.id
       ))
       AND (
         (w.initial AND EXISTS (
           SELECT 1 FROM main.items s WHERE s.account_id = ?1
             AND s.kind IN (SELECT value FROM json_each((SELECT kinds FROM coverage))) AND ${validItemId("s.id")}
             AND NOT EXISTS (SELECT 1 FROM workspace_items i
               WHERE i.workspace_id = w.id AND i.id = s.id AND i.kind = s.kind)
         ))
         ${sourceGaps.map((check) => `OR ${check}`).join("\n")}
       ) LIMIT 1`,
      )
      .bind(...(privateReference ? [] : [...bindings, json(coverageKinds)])),
    ...(searchMailAllowed
      ? [mailSearchCounts(db, actor.accountId, words)]
      : []),
  ]);
  const readable = catalog!.results as unknown as (SearchWorkspace & {
    accessRevision: string;
  })[];
  const workspaces = readable.map(({ id, name, initial }) => ({
    id,
    name,
    initial: Boolean(initial),
  }));
  if (!workspaces.some(({ initial }) => initial))
    throw new Error("Initial workspace index unavailable");
  const authorized = new Set(workspaces.map(({ id }) => id));
  if (
    access &&
    !readable.some(
      ({ id, accessRevision }) =>
        id === access.workspaceId && accessRevision === access.accessRevision,
    )
  )
    throw new SearchAccessChanged();
  // Keep inaccessible relationship targets indistinguishable from missing ones.
  if (
    !relation &&
    !privateReference &&
    requiredWorkspaces.some((id) => !authorized.has(id))
  )
    return {
      results: [],
      mailIncomplete: false,
      workspaces,
      unavailable: true,
    };
  const mailboxes = (mail?.results ?? []) as { count: number; ready: number }[];
  const mailCount = mailboxes.reduce((total, box) => total + box.count, 0);
  const groups = counts!.results as unknown as {
    workspaceId: string | null;
    count: number;
  }[];
  if (mailCount) groups.push({ workspaceId: null, count: mailCount });
  const items = (
    page!.results as unknown as readonly (
      | (Extract<
          (typeof SearchResponse.Type)["results"][number],
          { kind: "mail" }
        > &
          MailSearchPeople)
      | (Omit<ItemSearchResult, "metadata"> & { metadata: string | null })
    )[]
  ).map((row) => {
    const { id, title, timestamp } = row;
    return row.kind === "mail"
      ? {
          id,
          title,
          kind: row.kind,
          timestamp,
          mailboxId: row.mailboxId,
          threadId: row.threadId,
          ...mailSearchCorrespondent(row),
        }
      : {
          id,
          title,
          kind: row.kind,
          timestamp,
          workspaceId: row.workspaceId,
          workspaceName: row.workspaceName,
          ...searchItemMetadata(row.metadata),
        };
  });
  return {
    results: items,
    workspaces,
    mailIncomplete: mailboxes.some(({ ready }) => !ready),
    indexIncomplete: coverage!.results.length > 0,
    ...searchPageTotals(groups, offset),
  };
};

export const searchPrivateRelations = async (
  db: D1Database,
  actor: WorkspaceActor,
  {
    reference,
    filters,
    offset,
    includePrevious,
  }: typeof PrivateRelationSearch.Type,
  access: NonNullable<ReturnType<typeof parseItemCursor>>,
): Promise<typeof SearchResponse.Type | null> => {
  if (
    !Number.isSafeInteger(offset + searchLimit) ||
    (reference.source === "workspace" &&
      reference.workspaceId !== access.workspaceId) ||
    (reference.source === "workspace") !== mailResultsOnly(filters)
  )
    return null;
  try {
    return await aggregateSearch(
      db,
      actor,
      filters,
      {
        excludeFiles: false,
        excludeTasks: false,
        linkFrom: null,
        linkKind: null,
        format: catalogItemsFormat,
      },
      offset,
      access,
      reference,
      includePrevious,
    );
  } catch (error) {
    if (error instanceof SearchAccessChanged) return null;
    throw error;
  }
};

export const searchResponse = async (
  db: D1Database,
  params: URLSearchParams,
  request: Request,
  verifySession: () => Promise<
    ({ subjectId: string } & Omit<WorkspaceActor, "accountId">) | null
  >,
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
    const workspaces = params.getAll("workspace");
    const aggregate = workspaces.length > 0;
    const refs = (name: string) =>
      params.getAll(name).map((value) => {
        const [workspaceId, id, extra] = value.split("/");
        return extra === undefined ? { workspaceId, id } : null;
      });
    const tags = refs("workspaceTag");
    const projects = refs("workspaceProject");
    const workspaceRelated = refs("workspaceRelated");
    const offset = params.get("offset") ?? "0";
    const ready = params.get("ready");
    const types = params.getAll("itemType");
    const filters = {
      query: params.get("q") ?? "",
      type: params.get("type") ?? "all",
      ...(types.length ? { types } : {}),
      tagIds: params.getAll("tag"),
      sort: params.get("sort") ?? "recent",
      ...(related.length ? { relatedTo: related[0]! } : {}),
      ...(aggregate
        ? {
            workspaceIds:
              workspaces.length === 1 && workspaces[0] === "all"
                ? []
                : workspaces,
            workspaceTags: tags,
            workspaceProjects: projects,
            ...(workspaceRelated.length
              ? { workspaceRelated: workspaceRelated[0] }
              : {}),
            ...(ready === "1" ? { ready: true } : {}),
          }
        : {}),
    };
    const expectedAccess = request.headers.get(itemsAccessHeader);
    const access =
      expectedAccess === null ? undefined : parseItemCursor(expectedAccess);
    const linkFrom = params.get("linkFrom");
    const linkKind = params.get(searchLinkKindParam);
    const format = itemReadFormat(request.headers.get(itemsAcceptFormatHeader));
    const allowed = readableItemKinds(format);
    if (
      (expectedAccess !== null &&
        (!access ||
          workspaces.length !== 1 ||
          workspaces[0] !== access.workspaceId)) ||
      !Schema.is(SearchRequest)(filters) ||
      (filters.type === "tag-choices" &&
        (!aggregate || !allowed.includes("tag"))) ||
      (filters.type === "relation-choices" && !aggregate) ||
      (!["all", "items", "mail", "tag-choices", "relation-choices"].includes(
        filters.type,
      ) &&
        !allowed.some((kind) => itemCatalog[kind].search === filters.type)) ||
      (filters.types &&
        ((filters.type !== "all" && filters.type !== "items") ||
          filters.types.some(
            (type) =>
              type !== "mail" &&
              !allowed.some((kind) => itemCatalog[kind].search === type),
          ))) ||
      !/^\d+$/u.test(offset) ||
      !Number.isSafeInteger(Number(offset) + searchLimit) ||
      (ready !== null && ready !== "1") ||
      workspaceRelated.length > 1 ||
      (!aggregate &&
        (filters.sort === "workspace" ||
          Number(offset) ||
          tags.length ||
          projects.length ||
          workspaceRelated.length ||
          ready !== null)) ||
      (workspaceRelated.length > 0 &&
        (related.length > 0 || linkFrom !== null || filters.type === "mail")) ||
      (aggregate &&
        linkFrom !== null &&
        (workspaces.length !== 1 || !Schema.is(WorkspaceId)(workspaces[0]))) ||
      related.length > 1 ||
      (linkKind !== null &&
        (linkFrom === null ||
          params.getAll(searchLinkKindParam).length !== 1 ||
          !Schema.is(ItemSummary.fields.kind)(linkKind) ||
          !allowed.includes(linkKind))) ||
      (related.length && (linkFrom !== null || filters.type === "mail")) ||
      (linkFrom !== null &&
        (filters.type !== "items" ||
          filters.types ||
          !Schema.is(ItemId)(linkFrom)))
    )
      return reply({ error: "Invalid search filters" }, 400);
    const options = {
      excludeFiles: params.get(searchExcludeFilesParam) === "1",
      excludeTasks: params.get(searchExcludeTasksParam) === "1",
      linkFrom,
      linkKind,
      format,
    };
    return reply(
      aggregate
        ? await aggregateSearch(
            db,
            { ...session, accountId: session.subjectId },
            filters,
            options,
            Number(offset),
            access,
          )
        : await search(db, session.subjectId, filters, options),
    );
  } catch (error) {
    if (error instanceof SearchAccessChanged)
      return reply(
        { error: "Workspace access changed" },
        itemsAccessChangedStatus,
      );
    return reply({ error: "Search is unavailable. Try again." }, 503);
  }
};
