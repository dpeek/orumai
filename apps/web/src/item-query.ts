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
  type ItemIndex,
  type ItemSource,
} from "./item-sync-contract.ts";
import {
  matchesRelation,
  relationMembers,
  taskRelationMembers,
} from "./item-membership.ts";
import {
  itemCatalog,
  type ItemKind,
  type ItemSummary,
} from "./items-contract.ts";
import { compareBinary } from "./replica-records.ts";
import {
  requested,
  decodeWorkspaceSearchPage,
  compareTitles,
  compareSearchResults,
  type ItemSearchResult,
  searchApi,
  type SearchFilters,
  searchLinkKindParam,
  searchLimit,
  searchKinds,
  type SearchRequest,
  SearchResponse,
  searchWords,
  sqliteLower,
  type SearchWorkspace,
  workspaceSearchParams,
} from "./search-contract.ts";
import { blockedTaskIds } from "./tasks-filters.ts";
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
  const words = searchWords(query).map(sqliteLower);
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
  const matches = index.items.filter((item) => {
    if ((kind && item.kind !== kind) || (kinds && !kinds.includes(item.kind)))
      return false;
    if (excluded.has(item.id) || !matchesRelation(item.id, relatedTo, related))
      return false;
    if (tags.size && !item.tagIds.some((id) => tags.has(id))) return false;
    if (
      projects.size &&
      (!item.task?.projectId || !projects.has(item.task.projectId))
    )
      return false;
    if (
      blocked &&
      (item.task?.status !== "not-started" || blocked.has(item.id))
    )
      return false;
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
  const kinds = searchKinds(filters.type, filters.types);
  if (!kinds.length || !requested(filters)) return [];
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
  const {
    workspaceIds,
    workspaceTags = [],
    workspaceProjects = [],
    workspaceRelated,
    relatedTo,
    ready,
    tagIds,
    type,
    sort,
  } = filters;
  const allowed = new Set(workspaces.map(({ id }) => id));
  const referenced = [
    ...workspaceTags,
    ...workspaceProjects,
    ...(workspaceRelated ? [workspaceRelated] : []),
  ];
  if (
    [
      ...(workspaceIds ?? []),
      ...referenced.map(({ workspaceId }) => workspaceId),
    ].some((id) => !allowed.has(id))
  )
    return {
      workspaces,
      results: [],
      unavailable: true,
      mailIncomplete: false,
    };
  if (
    type === "mail" ||
    (type === "all" &&
      !workspaceIds?.length &&
      filters.query.trim() &&
      !tagIds.length &&
      !workspaceTags.length &&
      !workspaceProjects.length &&
      !workspaceRelated &&
      !relatedTo &&
      !ready)
  )
    return null;

  const rows: ItemSearchResult[] = [];
  const groups: { workspaceId: string; count: number }[] = [];
  for (const workspace of workspaces) {
    const matches = searchWorkspaceIndex(
      workspace,
      sources.get(workspace.id),
      filters,
    );
    if (!matches) return null;
    if (matches.length)
      groups.push({ workspaceId: workspace.id, count: matches.length });
    rows.push(...matches);
  }
  return {
    workspaces,
    groups: groups.sort((a, b) => compareBinary(a.workspaceId, b.workspaceId)),
    mailIncomplete: false,
    total: rows.length,
    results: rows
      .sort(compareSearchResults(sort))
      .slice(offset, offset + searchLimit),
    nextOffset:
      offset + searchLimit < rows.length ? offset + searchLimit : null,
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
): ItemSearchResult[] | null => {
  const { workspaceIds, workspaceRelated, relatedTo, ready, tagIds } = filters;
  const workspaceTags = filters.workspaceTags ?? [];
  const workspaceProjects = filters.workspaceProjects ?? [];
  const kinds = requested(filters)
    ? searchKinds(filters.type, filters.types).filter(
        (kind) => !(ready || workspaceProjects.length) || kind === "task",
      )
    : [];
  if (
    !kinds.length ||
    (workspaceIds?.length && !workspaceIds.includes(workspace.id)) ||
    (workspaceRelated
      ? workspaceRelated.workspaceId !== workspace.id
      : relatedTo && !workspace.initial)
  )
    return [];
  const tags = [
    ...(workspace.initial ? tagIds : []),
    ...workspaceTags
      .filter((ref) => ref.workspaceId === workspace.id)
      .map(({ id }) => id),
  ];
  const projects = workspaceProjects
    .filter((ref) => ref.workspaceId === workspace.id)
    .map(({ id }) => id);
  if (
    ((tagIds.length || workspaceTags.length) && !tags.length) ||
    (workspaceProjects.length && !projects.length)
  )
    return [];
  if (
    !index ||
    kinds.some((kind) => hasCoverageGap(index, kind)) ||
    (tags.length && hasCoverageGap(index, "tag")) ||
    (projects.length && hasCoverageGap(index, "project")) ||
    (ready && !index.edges && !index.source)
  )
    return null;
  return queryItemIndex(index, {
    query: filters.query,
    tagIds: tags,
    projectIds: projects,
    ready,
    relatedTo: workspaceRelated?.id ?? relatedTo,
    includeTaskRelationships: !!workspaceRelated && kinds.includes("task"),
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
  const contacts = !access
    ? (index?.items.filter((item) => item.kind === "contact") ?? [])
    : [];
  if (
    !access &&
    (kind === "contact" || contacts.some(({ id }) => id === sourceId))
  )
    return [];
  const excluded = [sourceId, ...excludeIds, ...contacts.map(({ id }) => id)];
  if (index)
    return queryItemIndex(index, {
      query,
      kind: kind ?? undefined,
      excludeIds: excluded,
      limit: searchLimit,
    }).map((row) =>
      workspace
        ? { ...row, workspaceId: workspace.id, workspaceName: workspace.name }
        : row,
    );
  const params = workspaceSearchParams({
    query,
    type: "items",
    tagIds: [],
    ...(workspace ? { workspaceIds: [workspace.id] } : {}),
  });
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
