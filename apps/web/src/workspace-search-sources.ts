import { checkReplicaAccess } from "./browser-replica-caches.ts";
import { Effect, Schema } from "effect";
import { searchWorkspaceIndex } from "./item-query.ts";
import { onScopeRevoked, replicaScope, scopeRevoked } from "./replica-scope.ts";
import {
  ItemSource,
  itemCursor,
  itemsAccessHeader,
  itemsAccountHeader,
  sameItemSource,
  type WorkspaceItemSync,
} from "./item-sync-contract.ts";
import {
  compareSearchResults,
  decodeWorkspaceSearchPage,
  searchApi,
  searchLimit,
  SearchFilters,
  type SearchResponse,
  type SearchWorkspace,
  workspaceSearchParams,
} from "./search-contract.ts";

export const SearchFallback = Schema.Struct({
  workspaceId: Schema.NullOr(Schema.String),
  filters: SearchFilters,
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
  filters: SearchFilters,
  mailAvailable: boolean,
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
  if (
    mailAvailable &&
    (filters.type === "mail" ||
      (filters.type === "all" &&
        !filters.workspaceIds?.length &&
        !filters.tagIds.length &&
        !filters.workspaceTags?.length &&
        !filters.workspaceProjects?.length &&
        !filters.relatedTo &&
        !filters.workspaceRelated &&
        !filters.ready)) &&
    filters.query.trim()
  )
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

export const loadSearchFallbacks = (
  accountId: string,
  fallbacks: readonly (typeof SearchFallback.Type)[],
  offset: number,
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
          let pageOffset = 0;
          let page: typeof SearchResponse.Type;
          do {
            const response = await fetch(
              `${searchApi}?${workspaceSearchParams(filters, pageOffset)}`,
              {
                signal,
                cache: "no-store",
                headers: {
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
          } while (pageOffset <= offset && page.nextOffset === pageOffset);

          return {
            ...page,
            results,
            groups:
              page.groups?.filter(
                (group) => group.workspaceId === workspaceId,
              ) ?? [],
          };
        } finally {
          stop?.();
        }
      }).pipe(
        Effect.catch((failure) =>
          failure.cause instanceof SearchSessionExpired
            ? Effect.fail(failure.cause)
            : Effect.succeed<typeof SearchResponse.Type>({
                results: [],
                mailIncomplete: false,
                indexIncomplete: true,
                groups: [],
              }),
        ),
      ),
    { concurrency: 4 },
  ).pipe(
    Effect.map((pages): typeof SearchResponse.Type => ({
      results: pages.flatMap(({ results }) => results),
      groups: pages.flatMap(({ groups }) => groups ?? []),
      mailIncomplete: pages.some((page) => page.mailIncomplete),
      indexIncomplete: pages.some((page) => page.indexIncomplete),
      unavailable: pages.some(
        (page) => "unavailable" in page && page.unavailable,
      ),
    })),
  );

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
    .slice(offset, offset + searchLimit);
  return {
    groups,
    results,
    total,
    nextOffset: offset + searchLimit < total ? offset + searchLimit : null,
    mailIncomplete: remote?.mailIncomplete ?? false,
    indexIncomplete: fallbackIds.size > 0 && (remote?.indexIncomplete ?? false),
    unavailable:
      query.unavailable ||
      (fallbackIds.size > 0 && (remote?.unavailable ?? false)),
  };
};
