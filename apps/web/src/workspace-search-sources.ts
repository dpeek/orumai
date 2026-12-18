import { checkReplicaAccess } from "./browser-replica-caches.ts";
import { Effect, Schema } from "effect";
import { includesWorkspace } from "./active-workspaces.ts";
import { searchWorkspaceIndex } from "./item-query.ts";
import { onScopeRevoked, replicaScope, scopeRevoked } from "./replica-scope.ts";
import {
  ItemSource,
  itemCursor,
  itemsAccessHeader,
  itemReadHeaders,
  itemsAccountHeader,
  sameItemSource,
  type WorkspaceItemSync,
} from "./item-sync-contract.ts";
import {
  compareSearchResults,
  decodeWorkspaceSearchPage,
  searchApi,
  searchIncludesMail,
  searchLimit,
  type SearchFilters,
  SearchRequest,
  type SearchResponse,
  type SearchResult,
  type SearchWorkspace,
  workspaceSearchParams,
} from "./search-contract.ts";

export const SearchFallback = Schema.Struct({
  workspaceId: Schema.NullOr(Schema.String),
  filters: SearchRequest,
  source: Schema.optionalKey(ItemSource),
});

export const readableSource = (source: ItemSource, sync?: WorkspaceItemSync) =>
  (sync?.status !== "access-lost" && sync?.status !== "checking-access") ||
  !sameItemSource(sync.source, source);

export const sourceSnapshot = (
  source: ItemSource,
  sync?: WorkspaceItemSync,
) => {
  const snapshot = sync?.snapshot;
  return snapshot &&
    readableSource(source, sync) &&
    sameItemSource(sync.source, source) &&
    (sameItemSource(snapshot.source, source) ||
      (source.initial && !snapshot.source))
    ? snapshot
    : null;
};

export const workspaceQuery = (
  catalog: readonly SearchWorkspace[],
  sources: readonly ItemSource[],
  sync: Readonly<Record<string, WorkspaceItemSync>>,
  filters: SearchRequest,
  mailAvailable: boolean,
  activeWorkspaceIds: readonly string[] | null = null,
) => {
  const available = sources.filter((source) =>
    readableSource(source, sync[source.workspaceId]),
  );
  const authorized = new Set(available.map(({ workspaceId }) => workspaceId));
  const unavailable = [
    ...(filters.workspaceIds ?? []),
    ...(filters.workspaceTags ?? []).map(({ workspaceId }) => workspaceId),
    ...(filters.workspaceProjects ?? []).map(({ workspaceId }) => workspaceId),
    ...(filters.workspaceRelated ? [filters.workspaceRelated.workspaceId] : []),
  ].some((id) => !authorized.has(id));
  if (unavailable) return { local: [], fallbacks: [], unavailable };
  const local = [];
  const fallbacks: (typeof SearchFallback.Type)[] = [];
  for (const source of available) {
    const id = source.workspaceId;
    // Keep the selection separate from the saved query. Encoding an empty
    // intersection as workspaceIds: [] would search every workspace.
    if (!includesWorkspace(activeWorkspaceIds, id)) continue;
    const status = sync[id];
    const workspace = catalog.find((workspace) => workspace.id === id) ?? {
      id,
      initial: source.initial,
      name: source.name ?? (source.initial ? "Personal" : id),
    };
    const rows = searchWorkspaceIndex(
      workspace,
      sourceSnapshot(source, status) ?? undefined,
      filters,
    );
    if (rows) {
      if (rows.length) local.push({ workspaceId: id, rows });
    } else {
      fallbacks.push({
        workspaceId: id,
        source,
        filters: {
          ...filters,
          workspaceIds: [id],
          type: filters.type === "all" ? "items" : filters.type,
        },
      });
    }
  }
  if (mailAvailable && searchIncludesMail(filters))
    fallbacks.push({
      workspaceId: null,
      filters: {
        type: "mail",
        query: filters.query,
        tagIds: [],
        workspaceIds: [],
        ...(filters.sort ? { sort: filters.sort } : {}),
      },
    });
  return { local, fallbacks, unavailable };
};

export class SearchSessionExpired extends Error {}
class SearchPageFailed extends Error {}

export const loadSearchFallbacks = (
  accountId: string,
  fallbacks: readonly (typeof SearchFallback.Type)[],
  offset: number,
  {
    append = false,
    allPages = false,
  }: { append?: boolean; allPages?: boolean } = {},
) =>
  Effect.forEach(
    fallbacks,
    ({ workspaceId, filters, source }) =>
      Effect.tryPromise(async (lifetime) => {
        const controller = new AbortController();
        const scope = source && replicaScope(accountId, source);
        const stop = scope
          ? onScopeRevoked(scope, () => controller.abort())
          : undefined;
        try {
          if (scope && scopeRevoked(scope))
            throw new Error("Workspace access changed");
          const signal = AbortSignal.any([
            lifetime,
            controller.signal,
            AbortSignal.timeout(10_000),
          ]);
          const results = [];
          // A restored URL needs the whole prefix. Scrolling needs only the new page.
          let pageOffset = append ? offset : 0;
          let page: typeof SearchResponse.Type;
          do {
            const response = await fetch(
              `${searchApi}?${workspaceSearchParams(filters, pageOffset)}`,
              {
                signal,
                cache: "no-store",
                headers: {
                  ...itemReadHeaders,
                  [itemsAccountHeader]: accountId,
                  ...(source
                    ? { [itemsAccessHeader]: itemCursor(source, 0) }
                    : {}),
                },
              },
            );
            checkReplicaAccess(response, accountId, source);
            if (response.status === 401 || response.status === 403)
              throw new SearchSessionExpired();
            if (!response.ok) throw new Error("Search unavailable");
            page = decodeWorkspaceSearchPage(await response.json());
            signal.throwIfAborted();
            results.push(
              ...page.results.filter((row) =>
                workspaceId === null
                  ? row.kind === "mail"
                  : row.kind !== "mail" && row.workspaceId === workspaceId,
              ),
            );
            pageOffset += searchLimit;
          } while (
            (allPages || pageOffset <= offset) &&
            page.nextOffset === pageOffset
          );

          const group = page.groups?.find(
            (group) => group.workspaceId === workspaceId,
          );
          return {
            ...page,
            results,
            groups: group ? [group] : [{ workspaceId, count: 0 }],
          };
        } finally {
          stop?.();
        }
      }).pipe(
        Effect.catch((failure) => {
          if (failure.cause instanceof SearchSessionExpired)
            return Effect.fail(failure.cause);
          // Do not advance past a missing page in any of the merged sources.
          if (append) return Effect.fail(new SearchPageFailed());
          return Effect.succeed<typeof SearchResponse.Type>({
            results: [],
            mailIncomplete: false,
            mailUnavailable: workspaceId === null,
            indexIncomplete: workspaceId !== null,
            groups: [],
          });
        }),
      ),
    { concurrency: 4 },
  ).pipe(
    Effect.map((pages): typeof SearchResponse.Type => ({
      results: pages.flatMap(({ results }) => results),
      groups: pages.flatMap(({ groups }) => groups ?? []),
      mailIncomplete: pages.some((page) => page.mailIncomplete),
      mailUnavailable: pages.some((page) => page.mailUnavailable),
      indexIncomplete: pages.some((page) => page.indexIncomplete),
      unavailable: pages.some(
        (page) => "unavailable" in page && page.unavailable,
      ),
    })),
  );

export const searchResultKey = (row: SearchResult) =>
  row.kind === "mail"
    ? `mail-${row.mailboxId}-${row.id}`
    : `${row.workspaceId ?? ""}/${row.kind}-${row.id}`;

export const appendWorkspaceResults = (
  previous: typeof SearchResponse.Type,
  page: typeof SearchResponse.Type,
): typeof SearchResponse.Type => {
  const groups = new Map(
    previous.groups?.map((group) => [group.workspaceId, group]),
  );
  for (const group of page.groups ?? []) groups.set(group.workspaceId, group);
  // A live update can move a row across the boundary between requests.
  const rows = new Map(
    previous.results.map((row) => [searchResultKey(row), row]),
  );
  for (const row of page.results) rows.set(searchResultKey(row), row);
  return {
    ...page,
    groups: [...groups.values()],
    results: [...rows.values()].filter(
      (row) =>
        groups.get(row.kind === "mail" ? null : (row.workspaceId ?? ""))?.count,
    ),
    mailIncomplete: previous.mailIncomplete || page.mailIncomplete,
    mailUnavailable: !!(previous.mailUnavailable || page.mailUnavailable),
    indexIncomplete: !!(previous.indexIncomplete || page.indexIncomplete),
  };
};

export const mergeWorkspaceResults = (
  query: ReturnType<typeof workspaceQuery>,
  remote: typeof SearchResponse.Type | null,
  offset: number,
  sort: (typeof SearchFilters.Type)["sort"],
): typeof SearchResponse.Type => {
  const fallbackIds = new Set(
    query.fallbacks.map(({ workspaceId }) => workspaceId),
  );
  const groups = [
    ...query.local.map(({ workspaceId, rows }) => ({
      workspaceId,
      count: rows.length,
    })),
    ...(remote?.groups ?? []).filter(({ workspaceId }) =>
      fallbackIds.has(workspaceId),
    ),
  ];
  const total = groups.reduce((sum, { count }) => sum + count, 0);
  const results = [
    ...query.local.flatMap(({ rows }) => rows),
    ...(remote?.results ?? []).filter((row) =>
      fallbackIds.has(row.kind === "mail" ? null : (row.workspaceId ?? "")),
    ),
  ]
    .sort(compareSearchResults(sort))
    .slice(0, offset + searchLimit);
  return {
    groups,
    results,
    total,
    nextOffset: offset + searchLimit < total ? offset + searchLimit : null,
    mailIncomplete: fallbackIds.has(null) && !!remote?.mailIncomplete,
    mailUnavailable: fallbackIds.has(null) && !!remote?.mailUnavailable,
    indexIncomplete: fallbackIds.size > 0 && (remote?.indexIncomplete ?? false),
    unavailable:
      query.unavailable ||
      (fallbackIds.size > 0 && (remote?.unavailable ?? false)),
  };
};
