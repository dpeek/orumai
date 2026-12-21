import { Schema } from "effect";
import { replicaScope, scopeRevoked } from "./replica-scope.ts";
import {
  PrivateRelatedItem,
  PrivateRelatedItems,
  privateMailChoicesApi,
  privateMailRelationsApi,
  privateMailSearchApi,
  type PrivateRelationOrigin,
} from "./item-relations-contract.ts";
import type { PrivateRelationSearch } from "./search-contract.ts";
import {
  itemCursor,
  itemsAccessHeader,
  itemReadHeaders,
  itemsAccountHeader,
  type IndexedItem,
  type ItemIndex,
  type ItemSource,
} from "./item-sync-contract.ts";
import {
  matchesItemTags,
  matchesRelation,
  relationMembers,
  taskRelationMembers,
} from "./item-membership.ts";
import {
  itemCatalog,
  type ItemKind,
  type ItemSummary,
} from "./items-contract.ts";
import {
  decodeWorkspaceSearchPage,
  compareSearchResults,
  itemSearchRules,
  type ItemSearchMetadata,
  matchesTitleWords,
  pageSearchResults,
  scopedItemIds,
  type ItemSearchResult,
  searchApi,
  type SearchFilters,
  searchIncludesMail,
  searchLinkKindParam,
  searchLimit,
  type SearchRequest,
  SearchResponse,
  searchWords,
  type SearchWorkspace,
  workspaceSearchParams,
} from "./search-contract.ts";
import { blockedTaskIds, isReadyTask } from "./item-relationships.ts";
import { checkReplicaAccess } from "./browser-replica-caches.ts";

export type ItemQuery = {
  query?: string;
  kind?: ItemSummary["kind"];
  kinds?: readonly ItemKind[];
  tagIds?: readonly string[];
  relatedTo?: string;
  includeTaskRelationships?: boolean;
  excludeIds?: readonly string[];
  sort?: "recent" | "title";
  limit?: number;
  projectIds?: readonly string[];
  ready?: boolean;
};

const itemSearchMetadata = (
  item: IndexedItem,
  projects: ReadonlyMap<string, string>,
): ItemSearchMetadata | undefined => {
  const { kind, task, project, file, contact } = item;
  switch (kind) {
    case "task":
      return (
        task && {
          kind,
          status: task.status,
          projectName: projects.get(task.projectId ?? "") ?? null,
        }
      );
    case "project":
      return project && { kind, description: project.description };
    case "file":
      return (
        file && {
          kind,
          mediaType: file.mediaType,
          size: file.size,
          authored: file.authored,
        }
      );
    case "contact":
      if (!contact) return undefined;
      return {
        kind,
        contactKind: contact.kind,
        address:
          (contact.kind === "company"
            ? contact.domains[0]
            : contact.addresses[0]) ?? null,
      };
  }
};

export const queryItemIndex = (
  index: ItemIndex,
  {
    query = "",
    kind,
    kinds,
    tagIds,
    relatedTo,
    includeTaskRelationships,
    excludeIds,
    sort = "recent",
    limit,
    projectIds,
    ready,
  }: ItemQuery = {},
): ItemSearchResult[] => {
  const words = searchWords(query);
  const tags = new Set(tagIds);
  const excluded = new Set(excludeIds);
  const related = includeTaskRelationships
    ? taskRelationMembers(index, relatedTo)
    : relationMembers(index, relatedTo);
  const blocked = ready
    ? blockedTaskIds(
        index.items.flatMap(({ id, task }) =>
          task ? [{ id, status: task.status }] : [],
        ),
        index.edges ?? [],
      )
    : null;
  const projects = new Set(projectIds);
  const projectNames = new Map(
    index.items
      .filter(({ kind }) => kind === "project")
      .map(({ id, title }) => [id, title]),
  );
  const matches = index.items
    .filter((item) => {
      if ((kind && item.kind !== kind) || (kinds && !kinds.includes(item.kind)))
        return false;
      if (
        excluded.has(item.id) ||
        !matchesRelation(item.id, relatedTo, related)
      )
        return false;
      if (!matchesItemTags(item.tagIds, tags)) return false;
      if (
        projects.size &&
        (!item.task?.projectId || !projects.has(item.task.projectId))
      )
        return false;
      if (blocked && !isReadyTask(item.task, item.id, blocked)) return false;
      return matchesTitleWords(item.title, words);
    })
    .map((item) => {
      const { kind, id, title, updatedAt } = item;
      const metadata = itemSearchMetadata(item, projectNames);
      return {
        kind,
        id,
        title,
        timestamp: updatedAt,
        ...(metadata ? { metadata } : {}),
      };
    });
  return matches.sort(compareSearchResults(sort)).slice(0, limit);
};

export const relatedItems = (index: ItemIndex, id: string): ItemSummary[] =>
  queryItemIndex(index, { relatedTo: id, sort: "title" }).map(
    ({ kind, id, title }) => ({ kind, id, title }),
  );

export const searchItemIndex = (index: ItemIndex, filters: SearchFilters) => {
  const { kinds } = itemSearchRules(filters);
  if (!kinds.length) return [];
  return queryItemIndex(index, {
    ...filters,
    sort: filters.sort === "workspace" ? "recent" : filters.sort,
    kinds,
    limit: searchLimit,
  });
};

// A local page is usable only when every selected source covers the query.
// The authorized catalog is supplied by the caller for the current session.
export const searchWorkspaceIndexes = (
  workspaces: readonly SearchWorkspace[],
  sources: ReadonlyMap<string, ItemIndex>,
  filters: SearchFilters,
  offset = 0,
): typeof SearchResponse.Type | null => {
  const rules = itemSearchRules(filters);
  const allowed = new Set(workspaces.map(({ id }) => id));
  if (rules.requiredWorkspaces.some((id) => !allowed.has(id)))
    return {
      workspaces,
      results: [],
      unavailable: true,
      mailIncomplete: false,
    };
  if (searchIncludesMail(filters)) return null;

  const rows: ItemSearchResult[] = [];
  const groups: { workspaceId: string; count: number }[] = [];
  for (const workspace of workspaces) {
    const matches = searchWorkspaceIndex(
      workspace,
      sources.get(workspace.id),
      filters,
      rules,
    );
    if (!matches) return null;
    if (matches.length)
      groups.push({ workspaceId: workspace.id, count: matches.length });
    rows.push(...matches);
  }
  return {
    workspaces,
    mailIncomplete: false,
    ...pageSearchResults(rows, groups, filters.sort, offset),
  };
};

// Older snapshots may omit a signal. Only an explicit gap requires a fallback.
const hasCoverageGap = (index: ItemIndex, kind: ItemKind) => {
  const field = itemCatalog[kind].coverage;
  return field !== null && (index[field] === null || index[field] === false);
};

export const searchWorkspaceIndex = (
  workspace: SearchWorkspace,
  index: ItemIndex | undefined,
  filters: SearchRequest,
  rules = itemSearchRules(filters),
): ItemSearchResult[] | null => {
  const { workspaceIds, relation, ready, legacyTags, kinds, coverageKinds } =
    rules;
  if (
    !kinds.length ||
    (workspaceIds.length && !workspaceIds.includes(workspace.id)) ||
    (relation &&
      (relation.workspaceId === null
        ? !workspace.initial
        : relation.workspaceId !== workspace.id))
  )
    return [];
  const tags = [
    ...(workspace.initial ? legacyTags : []),
    ...scopedItemIds(rules.tags, workspace.id),
  ];
  const projects = scopedItemIds(rules.projects, workspace.id);
  if (
    ((legacyTags.length || rules.tags.length) && !tags.length) ||
    (rules.projects.length && !projects.length)
  )
    return [];
  if (
    !index ||
    coverageKinds.some((kind) => hasCoverageGap(index, kind)) ||
    ((ready || (rules.relationship === "tasks" && kinds.includes("task"))) &&
      !index.edges &&
      !index.source)
  )
    return null;
  return queryItemIndex(index, {
    query: filters.query,
    tagIds: tags,
    projectIds: projects,
    ready,
    relatedTo: relation?.id,
    includeTaskRelationships:
      rules.relationship === "tasks" && kinds.includes("task"),
    kinds,
  }).map((row) => ({
    ...row,
    workspaceId: workspace.id,
    workspaceName: workspace.name,
  }));
};

export class ItemQuerySessionExpired extends Error {}

export const privateRelationRequest = (
  accountId: string,
  source: ItemSource,
  path: string,
  method: "POST" | "PUT" | "DELETE",
  body: unknown,
  signal: AbortSignal,
) =>
  fetch(path, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    method,
    cache: "no-store",
    headers: {
      "content-type": "application/json",
      "x-effect-auth-csrf": "1",
      [itemsAccountHeader]: accountId,
      [itemsAccessHeader]: itemCursor(source, 0),
    },
    body: JSON.stringify(body),
  });

const readPrivateRelations = async <A>(
  accountId: string,
  source: ItemSource,
  path: string,
  body: unknown,
  signal: AbortSignal,
  decode: (payload: unknown) => A,
) => {
  const scope = replicaScope(accountId, source);
  const unavailable = () =>
    scopeRevoked(scope) ||
    (typeof navigator !== "undefined" && navigator.onLine === false);
  if (unavailable()) return null;
  const response = await privateRelationRequest(
    accountId,
    source,
    path,
    "POST",
    body,
    signal,
  );
  checkReplicaAccess(response, accountId, source);
  if (response.status === 401 || response.status === 403)
    throw new ItemQuerySessionExpired();
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Related items unavailable");
  const payload: unknown = await response.json();
  return unavailable() ? null : decode(payload);
};

export const readPrivateRelatedItems = (
  accountId: string,
  source: ItemSource,
  body: { origin: PrivateRelationOrigin; query?: string },
  signal: AbortSignal,
) =>
  readPrivateRelations(
    accountId,
    source,
    privateMailRelationsApi,
    body,
    signal,
    Schema.decodeUnknownSync(PrivateRelatedItems),
  );

export const queryPrivateRelationChoices = (
  accountId: string,
  source: ItemSource,
  kind: "mail" | "workspace",
  query: string,
  signal: AbortSignal,
) =>
  readPrivateRelations(
    accountId,
    source,
    privateMailChoicesApi,
    { source: kind, query },
    signal,
    Schema.decodeUnknownSync(Schema.Array(PrivateRelatedItem)),
  );

export const queryPrivateRelationPage = (
  accountId: string,
  source: ItemSource,
  query: typeof PrivateRelationSearch.Type,
  signal: AbortSignal,
) =>
  readPrivateRelations(
    accountId,
    source,
    privateMailSearchApi,
    query,
    signal,
    decodeWorkspaceSearchPage,
  );

export const queryItems = async ({
  accountId,
  sourceId,
  workspace,
  access,
  kind,
  query,
  index,
  excludeIds,
  signal,
}: {
  accountId: string;
  sourceId: string;
  workspace?: SearchWorkspace;
  access?: ItemSource;
  kind?: ItemSummary["kind"] | null;
  query: string;
  index: ItemIndex | null;
  excludeIds: readonly string[];
  signal: AbortSignal;
}): Promise<readonly ItemSearchResult[]> => {
  signal.throwIfAborted();
  if (access?.writable === false) return [];
  const contacts = !access
    ? (index?.items.filter((item) => item.kind === "contact") ?? [])
    : [];
  if (
    !access &&
    (kind === "contact" || contacts.some(({ id }) => id === sourceId))
  )
    return [];
  const excluded = [sourceId, ...excludeIds, ...contacts.map(({ id }) => id)];
  const filters = {
    query,
    type: "items",
    tagIds: [],
    ...(workspace ? { workspaceIds: [workspace.id] } : {}),
  } as const;
  const { kinds } = itemSearchRules(filters, {
    linkFrom: sourceId,
    linkKind: kind,
  });
  if (index && !kinds.some((kind) => hasCoverageGap(index, kind)))
    return queryItemIndex(index, {
      query,
      kinds,
      excludeIds: excluded,
      limit: searchLimit,
    }).map((row) =>
      workspace
        ? { ...row, workspaceId: workspace.id, workspaceName: workspace.name }
        : row,
    );
  const params = workspaceSearchParams(filters);
  params.set("linkFrom", sourceId);
  if (kind) params.set(searchLinkKindParam, kind);
  const response = await fetch(`${searchApi}?${params}`, {
    signal,
    cache: "no-store",
    headers: {
      ...itemReadHeaders,
      [itemsAccountHeader]: accountId,
      ...(access ? { [itemsAccessHeader]: itemCursor(access, 0) } : {}),
    },
  });
  checkReplicaAccess(response, accountId, access);
  if (response.status === 401 || response.status === 403)
    throw new ItemQuerySessionExpired();
  if (!response.ok) throw new Error("Item search failed");
  const payload: unknown = await response.json();
  const { results, unavailable, indexIncomplete } = workspace
    ? decodeWorkspaceSearchPage(payload)
    : Schema.decodeUnknownSync(SearchResponse)(payload);
  if (unavailable || indexIncomplete)
    throw new Error("Workspace search is unavailable");
  const ids = new Set(excluded);
  return results.filter(
    (item): item is ItemSearchResult =>
      item.kind !== "mail" &&
      (!workspace || workspace.id === item.workspaceId) &&
      (!kind || item.kind === kind) &&
      !ids.has(item.id),
  );
};
