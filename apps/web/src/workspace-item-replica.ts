import { Effect, Queue, Schema, Stream } from "effect";
import { readSessionChange } from "./browser-session-change.ts";
import {
  decodeItemPage,
  initialItemReplica,
  itemChecks,
  onItemAccessCheck,
  readLegacyItemPage,
  replayItems,
  type ItemReplicaUpdate,
} from "./item-replica.ts";
import {
  itemChangesApi,
  itemCursor,
  itemFormatOffer,
  itemSourcesApi,
  itemsAcceptFormatHeader,
  itemsAccountHeader,
  itemsFormatHeader,
  ItemSources,
  sameItemSource,
  workspaceDirectoryItemsFormat,
  workspaceItemsFormat,
  workspaceItemVersionOf,
  type ItemIndex,
  type ItemSourceInventory,
  type ItemSource,
  type ItemSourceRef,
  type WorkspaceItemSync,
} from "./item-sync-contract.ts";
import { invalidateReplicaScope } from "./browser-replica-caches.ts";
import {
  cachedItemScopes,
  readInitialItemCache,
  readScopedItemCache,
  replaceReplayedItemCache,
  writeScopedItemCache,
} from "./item-cache.ts";
import { reconcileFileCaches } from "./file-item-caches.ts";
import { filesFromItems } from "./item-files.ts";
import { onScopeRevoked, replicaScope, scopeRevoked } from "./replica-scope.ts";
import { workspaceIdHeader } from "./workspaces-contract.ts";

export const WorkspaceItemActivity = Schema.TaggedStruct(
  "WorkspaceItemActivity",
  { active: Schema.Boolean, failed: Schema.Boolean },
);
export type WorkspaceItemReplicaUpdate =
  | ItemReplicaUpdate
  | WorkspaceItemSync
  | ItemSourceInventory
  | typeof WorkspaceItemActivity.Type;
const decodeSources = Schema.decodeUnknownSync(ItemSources);
const parallelPages = 4;
const requestSignal = (signal: AbortSignal) =>
  AbortSignal.any([signal, AbortSignal.timeout(10_000)]);

const readWorkspacePage = async (
  accountId: string,
  source: ItemSource,
  version: number,
  signal: AbortSignal,
) => {
  const response = await fetch(
    `${itemChangesApi}?after=${itemCursor(source, version)}`,
    {
      headers: {
        [itemsAccountHeader]: accountId,
        [itemsAcceptFormatHeader]: itemFormatOffer(
          workspaceDirectoryItemsFormat,
        ),
        [itemsFormatHeader]: workspaceItemsFormat,
        [workspaceIdHeader]: source.workspaceId,
      },
      signal: requestSignal(signal),
      cache: "no-store",
    },
  );
  if (response.status === 401 || response.status === 403)
    return "session-expired" as const;
  if (response.status === 404) return "access-lost" as const;
  if (response.status === 409) return "cursor-stale" as const;
  if (!response.ok) throw new Error("Could not sync workspace items");
  const page = decodeItemPage(await response.json());
  if (
    response.headers.get(workspaceIdHeader) !== source.workspaceId ||
    workspaceItemVersionOf(response, source) !== page.version ||
    page.changes.some(({ kind }) => kind === "tag")
  )
    throw new Error("Invalid workspace item page");
  return {
    current: true,
    format: response.headers.get(itemsFormatHeader),
    page,
  };
};

type Feed = {
  source: ItemSource | null;
  snapshot: ItemIndex | null;
  replay?: { pages: ReturnType<typeof replayItems>; after: number };
  refreshAfterReplay?: boolean;
  controller: AbortController;
  blocked?: boolean;
  rewind?: boolean;
  published?: WorkspaceItemSync;
  unwatch?: () => void;
  restoring?: boolean;
  persisted?: boolean;
  checking?: boolean;
  request?: AbortController;
};

const makeFeed = (
  source: ItemSource | null,
  snapshot: ItemIndex | null,
): Feed => ({ source, snapshot, controller: new AbortController() });

// A slot covers one page. Replays return to the end of the queue, and a
// failed request leaves its draft and cursor available on the next refresh.
const syncWorkspaces = (
  accountId: string,
  cached: ItemIndex | null,
  primary: ReturnType<typeof initialItemReplica>,
  signal: AbortSignal,
  current: () => boolean,
  emit: (update: WorkspaceItemReplicaUpdate) => void,
) => {
  const feeds = new Map<string, Feed>();
  const pending = new Set<Feed>();
  const running = new Set<Feed>();
  const legacy = makeFeed(null, cached?.source ? null : cached);
  let mode: "unknown" | "legacy" | "scoped" = "unknown";
  let initial = cached;
  const cachedSync: WorkspaceItemSync | undefined = cached?.source
    ? {
        source: cached.source,
        status: "syncing",
        progress: cached.version,
        snapshot: cached,
      }
    : undefined;
  if (cachedSync) emit(cachedSync);
  else if (cached) emit(cached);
  else if (globalThis.navigator?.onLine === false) emit("unavailable");
  let legacyFailed = false;
  let discoveryPending = false;
  let discovering = false;
  let expired = false;
  let accessCheck = 0;
  const live = () => !signal.aborted && !expired && current();
  let active = false;
  let failed = false;
  const reportActivity = () => {
    if (!live()) return;
    const busy =
      discovering ||
      pending.size > 0 ||
      running.size > 0 ||
      [...feeds.values()].some((feed) => feed.restoring);
    if (active === busy) return;
    active = busy;
    emit({ _tag: "WorkspaceItemActivity", active, failed: !active && failed });
    if (!active) failed = false;
  };
  const publish = (feed: Feed, status: WorkspaceItemSync["status"]) => {
    if (feed.checking) status = "checking-access";
    const snapshot = feed.checking ? null : feed.snapshot;
    if (feed.source) {
      const progress =
        feed.replay?.after ??
        (sameItemSource(feed.snapshot?.source, feed.source)
          ? feed.snapshot!.version
          : 0);
      if (
        feed.published?.status !== status ||
        feed.published.progress !== progress ||
        feed.published.snapshot !== snapshot
      ) {
        feed.published = {
          source: feed.source,
          status,
          progress,
          snapshot,
        };
        emit(feed.published);
      }
    }
    if (!feed.source && status === "unavailable") {
      legacyFailed = true;
      emit("unavailable");
    }
  };
  const remove = (feed: Feed) => {
    feed.unwatch?.();
    feed.controller.abort();
    pending.delete(feed);
    if (feed.source) feeds.delete(feed.source.workspaceId);
  };
  const lost = (feed: Feed) => {
    remove(feed);
    feed.checking = false;
    feed.snapshot = null;
    feed.replay = undefined;
    if (feed.source?.initial) {
      initial = null;
      remove(legacy);
    }
    if (feed.source) void invalidateReplicaScope(accountId, feed.source);
    publish(feed, "access-lost");
  };
  const hold = (feed: Feed) => {
    if (feed.checking) return;
    feed.checking = true;
    feed.request?.abort();
    feed.replay = undefined;
    feed.refreshAfterReplay = false;
    publish(feed, "checking-access");
  };
  const expire = () => {
    expired = true;
    emit("session-expired");
  };
  const pump = () => {
    if (!live()) return;
    for (const feed of pending) {
      if (running.size >= parallelPages) break;
      if (running.has(feed)) continue;
      pending.delete(feed);
      if (
        feed.blocked ||
        feed.checking ||
        feed.restoring ||
        feed.controller.signal.aborted
      )
        continue;
      running.add(feed);
      void read(feed).finally(() => {
        running.delete(feed);
        if (!feed.replay && feed.refreshAfterReplay) {
          feed.refreshAfterReplay = false;
          pending.add(feed);
        }
        pump();
      });
    }
    reportActivity();
  };
  const read = async (feed: Feed) => {
    const request = new AbortController();
    feed.request = request;
    const pageSignal = AbortSignal.any([
      signal,
      feed.controller.signal,
      request.signal,
    ]);
    const { source } = feed;
    const scope = source ? replicaScope(accountId, source) : null;
    const active = () =>
      live() && !pageSignal.aborted && (!scope || !scopeRevoked(scope));
    try {
      if (!feed.replay) {
        const base =
          !feed.rewind &&
          (!source || sameItemSource(feed.snapshot?.source, source))
            ? feed.snapshot
            : null;
        const pages = replayItems(base);
        const first = pages.next();
        if (first.done) throw new Error("Missing initial item cursor");
        feed.replay = { pages, after: first.value };
      }
      const { pages, after } = feed.replay;
      const result = source
        ? await readWorkspacePage(accountId, source, after, pageSignal)
        : await readLegacyItemPage(accountId, after, pageSignal);
      if (!active()) return;
      if (result === "session-expired") return expire();
      if (result === "access-lost") {
        lost(feed);
        discover();
        return;
      }
      if (result === "cursor-stale") {
        const rewound = after === 0 && feed.rewind;
        feed.blocked = true;
        feed.rewind = true;
        hold(feed);
        if (!rewound) discover();
        return;
      }
      let step: ReturnType<typeof pages.next>;
      try {
        step = pages.next(result);
      } catch (error) {
        feed.replay = undefined;
        throw error;
      }
      if (!step.done) {
        feed.replay.after = step.value;
        publish(feed, "syncing");
        pending.add(feed);
        return;
      }
      feed.replay = undefined;
      const rewind = feed.rewind;
      feed.rewind = false;
      const snapshot =
        step.value === feed.snapshot || !source
          ? step.value
          : { ...step.value, source };
      const previous = feed.snapshot;
      feed.snapshot = snapshot;
      const changed = snapshot !== previous;
      if (scope && source && (changed || !feed.persisted)) {
        await writeScopedItemCache(
          accountId,
          source,
          snapshot,
          pageSignal,
          active,
          Boolean(
            source.initial && initial && !initial.source && !feed.persisted,
          ),
          replaceReplayedItemCache(previous, snapshot, rewind),
        ).then(
          () => {
            feed.persisted = true;
          },
          () => {},
        );
        if (!active()) return;
        const files = filesFromItems(snapshot);
        if (files)
          void reconcileFileCaches(
            scope,
            filesFromItems(previous),
            files,
            active,
          );
      } else if (!source && snapshot !== initial) {
        await primary.save(snapshot, pageSignal, previous);
        if (!active()) return;
      }
      if (!source && (snapshot !== initial || legacyFailed)) {
        emit(snapshot);
        legacyFailed = false;
      }
      if (!source || source.initial) initial = snapshot;
      publish(feed, "ready");
    } catch {
      if (active()) {
        if (feed.snapshot) failed = true;
        publish(feed, "unavailable");
      }
    } finally {
      feed.request = undefined;
    }
  };
  let stopWatchingInitial: (() => void) | undefined;
  let inventory: string | undefined;
  const reconcile = (discovered: readonly ItemSource[]) => {
    stopWatchingInitial?.();
    const sources = discovered.filter(
      (source) => !scopeRevoked(replicaScope(accountId, source)),
    );
    const next = JSON.stringify(sources);
    if (inventory !== next) {
      inventory = next;
      emit({ sources });
    }
    const authorized = new Map(
      sources.map((source) => [source.workspaceId, source]),
    );
    for (const [id, feed] of feeds) {
      const source = authorized.get(id);
      if (!source || !sameItemSource(feed.source ?? undefined, source))
        lost(feed);
    }
    if (
      initial?.source &&
      !sameItemSource(
        authorized.get(initial.source.workspaceId),
        initial.source,
      )
    )
      lost(makeFeed(initial.source, initial));
    for (const source of sources) {
      const prior = feeds.get(source.workspaceId);
      if (prior) {
        if (prior.checking) {
          prior.checking = false;
          publish(prior, "syncing");
        }
        prior.blocked = false;
        pending.add(prior);
        continue;
      }
      const scope = replicaScope(accountId, source);
      const feed = makeFeed(
        source,
        source.initial && sameItemSource(initial?.source, source)
          ? initial
          : null,
      );
      // The cold-start cache is already visible. Reuse it for this grant
      // and bind it on the first successful read, including migrated caches.
      if (feed.snapshot && feed.snapshot === cachedSync?.snapshot)
        feed.published = cachedSync;
      feed.restoring = !feed.snapshot;
      const restore = async () => {
        const cached = await readScopedItemCache(accountId, source).catch(
          () => null,
        );
        if (!live() || feed.controller.signal.aborted) return;
        if (cached) {
          feed.snapshot = cached;
          feed.persisted = true;
        }
        feed.restoring = false;
        publish(feed, "syncing");
        pending.add(feed);
        pump();
      };
      feeds.set(source.workspaceId, feed);
      feed.unwatch = onScopeRevoked(scope, () => {
        if (!live() || feed.controller.signal.aborted) return;
        lost(feed);
        discover();
      });
      signal.addEventListener("abort", feed.unwatch, {
        once: true,
        signal: feed.controller.signal,
      });
      publish(feed, "syncing");
      if (feed.restoring) void restore();
      else pending.add(feed);
    }
    pump();
  };
  const discover = () => {
    if (!live()) return;
    discoveryPending = true;
    if (discovering) return;
    discovering = true;
    reportActivity();
    void (async () => {
      try {
        while (discoveryPending && live()) {
          discoveryPending = false;
          if (globalThis.navigator?.onLine === false) return;
          const check = accessCheck;
          try {
            const previous = await cachedItemScopes(accountId).catch(() => []);
            if (!live()) return;
            const response = await fetch(itemSourcesApi, {
              headers: { [itemsAccountHeader]: accountId },
              cache: "no-store",
              signal: requestSignal(signal),
            });
            if (!live()) return;
            if (response.status === 401 || response.status === 403)
              return expire();
            if (response.status === 404 && mode !== "scoped") {
              mode = "legacy";
              pending.add(legacy);
              pump();
              continue;
            }
            if (
              !response.ok ||
              response.headers.get(itemsFormatHeader) !== workspaceItemsFormat
            )
              throw new Error("Could not discover item sources");
            const sources = decodeSources(await response.json());
            if (!live()) return;
            if (check !== accessCheck) continue;
            mode = "scoped";
            remove(legacy);
            reconcile(sources);
            for (const cached of previous) {
              if (
                !sources.some((source) => sameItemSource(cached, source)) &&
                !scopeRevoked(replicaScope(accountId, cached))
              )
                void invalidateReplicaScope(accountId, cached);
            }
          } catch {
            if (!live()) return;
            if (initial || inventory !== undefined) failed = true;
            if (mode === "unknown") publish(legacy, "unavailable");
            for (const feed of feeds.values()) {
              if (feed.source?.initial) pending.add(feed);
              else hold(feed);
            }
            pump();
          }
        }
      } finally {
        discovering = false;
        reportActivity();
      }
    })();
  };
  onItemAccessCheck(accountId, signal, (workspaceId) => {
    accessCheck++;
    for (const feed of feeds.values()) {
      if (
        workspaceId
          ? feed.source?.workspaceId === workspaceId
          : !feed.source?.initial
      )
        hold(feed);
    }
    discover();
  });
  if (initial?.source) {
    const source = initial.source;
    stopWatchingInitial = onScopeRevoked(
      replicaScope(accountId, source),
      () => {
        stopWatchingInitial?.();
        if (live()) {
          lost(makeFeed(source, initial));
          discover();
        }
      },
    );
    signal.addEventListener("abort", stopWatchingInitial, { once: true });
  }
  return (sources: readonly ItemSourceRef[] | undefined) => {
    if (!live()) return;
    if (!sources || mode !== "scoped") return discover();
    for (const source of sources) {
      const feed = feeds.get(source.workspaceId);
      if (
        !feed?.source ||
        !sameItemSource(feed.source, source) ||
        feed.checking ||
        scopeRevoked(replicaScope(accountId, feed.source))
      )
        return discover();
    }
    for (const { workspaceId } of sources) {
      const feed = feeds.get(workspaceId)!;
      // A continuation page shares the pending slot with a notification.
      // Remember the notification until the replay has fully finished.
      if (feed.replay || running.has(feed)) feed.refreshAfterReplay = true;
      pending.add(feed);
    }
    pump();
  };
};

export const workspaceItemReplica = (
  accountId: string,
): Stream.Stream<WorkspaceItemReplicaUpdate> =>
  Stream.callback<WorkspaceItemReplicaUpdate>((queue) =>
    Effect.gen(function* () {
      const session = readSessionChange();
      const current = () => session === readSessionChange();
      const controller = yield* Effect.acquireRelease(
        Effect.sync(() => new AbortController()),
        (controller) => Effect.sync(() => controller.abort()),
      );
      const emit = (update: WorkspaceItemReplicaUpdate) =>
        Queue.offerUnsafe(queue, update);
      const primary = initialItemReplica(accountId, current);
      const cached = yield* Effect.promise(() =>
        readInitialItemCache(accountId).catch(() => null),
      );
      if (!current() || controller.signal.aborted) return;
      const check = syncWorkspaces(
        accountId,
        cached?.source && scopeRevoked(replicaScope(accountId, cached.source))
          ? null
          : cached,
        primary,
        controller.signal,
        current,
        emit,
      );
      yield* Stream.runForEach(itemChecks(accountId), (sources) =>
        Effect.sync(() => check(sources)),
      );
    }),
  ).pipe(
    Stream.changesWith((previous, next) => previous === next),
    Stream.takeUntil((update) => update === "session-expired"),
  );
