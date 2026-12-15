import { Effect, Queue, Schema, Stream } from "effect";
import { readSessionChange } from "./browser-session-change.ts";
import {
  decodeItemPage,
  initialItemReplica,
  itemChecks,
  readLegacyItemPage,
  replayItems,
  type ItemReplicaUpdate,
} from "./item-replica.ts";
import {
  itemChangesApi,
  itemCursor,
  itemSourcesApi,
  itemsAccountHeader,
  itemsFormatHeader,
  ItemSources,
  sameItemSource,
  workspaceItemsFormat,
  workspaceItemVersionOf,
  type ItemIndex,
  type ItemSource,
  type WorkspaceItemSync,
} from "./item-sync-contract.ts";
import { workspaceIdHeader } from "./workspaces-contract.ts";

type Update = ItemReplicaUpdate | WorkspaceItemSync;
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
  return { current: true, page };
};

type Feed = {
  source: ItemSource | null;
  snapshot: ItemIndex | null;
  replay?: { pages: ReturnType<typeof replayItems>; after: number };
  controller: AbortController;
  blocked?: boolean;
  rewind?: boolean;
  published?: WorkspaceItemSync;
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
  emit: (update: Update) => void,
) => {
  const feeds = new Map<string, Feed>();
  const pending = new Set<Feed>();
  const running = new Set<Feed>();
  const legacy = makeFeed(null, cached);
  let mode: "unknown" | "legacy" | "scoped" = "unknown";
  let initial = cached;
  let primaryFailed = false;
  let discoveryPending = false;
  let discovering = false;
  let expired = false;
  const live = () => !signal.aborted && !expired && current();
  const publish = (feed: Feed, status: WorkspaceItemSync["status"]) => {
    if (feed.source) {
      const progress =
        feed.replay?.after ??
        (sameItemSource(feed.snapshot?.source, feed.source)
          ? feed.snapshot!.version
          : 0);
      if (
        feed.published?.status !== status ||
        feed.published.progress !== progress ||
        feed.published.snapshot !== feed.snapshot
      ) {
        feed.published = {
          source: feed.source,
          status,
          progress,
          snapshot: feed.snapshot,
        };
        emit(feed.published);
      }
    }
    if ((!feed.source || feed.source.initial) && status === "unavailable") {
      primaryFailed = true;
      emit("unavailable");
    }
  };
  const remove = (feed: Feed) => {
    feed.controller.abort();
    pending.delete(feed);
    if (feed.source) feeds.delete(feed.source.workspaceId);
  };
  const lost = (feed: Feed) => {
    remove(feed);
    feed.snapshot = null;
    feed.replay = undefined;
    if (feed.source?.initial) {
      initial = null;
      void primary.drop(feed.source);
    }
    publish(feed, "access-lost");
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
      if (feed.blocked || feed.controller.signal.aborted) continue;
      running.add(feed);
      void read(feed).finally(() => {
        running.delete(feed);
        pump();
      });
    }
  };
  const read = async (feed: Feed) => {
    const pageSignal = AbortSignal.any([signal, feed.controller.signal]);
    const { source } = feed;
    const active = () => live() && !pageSignal.aborted;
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
        return;
      }
      if (result === "cursor-stale") {
        feed.blocked = true;
        feed.rewind = true;
        feed.replay = undefined;
        publish(feed, "syncing");
        discover();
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
      feed.rewind = false;
      const snapshot =
        step.value === feed.snapshot || !source
          ? step.value
          : { ...step.value, source };
      feed.snapshot = snapshot;
      if (!source || source.initial) {
        const changed = snapshot !== initial;
        if (changed) {
          await primary.save(snapshot, pageSignal);
          if (!active()) return;
          initial = snapshot;
        }
        if (changed || primaryFailed) emit(snapshot);
        primaryFailed = false;
      }
      publish(feed, "ready");
    } catch {
      if (active()) publish(feed, "unavailable");
    }
  };
  const reconcile = (sources: readonly ItemSource[]) => {
    const discovered = new Set(sources.map(({ workspaceId }) => workspaceId));
    for (const [id, feed] of feeds) if (!discovered.has(id)) lost(feed);
    if (initial?.source && !discovered.has(initial.source.workspaceId))
      lost(makeFeed(initial.source, initial));
    for (const source of sources) {
      const prior = feeds.get(source.workspaceId);
      if (prior && sameItemSource(prior.source ?? undefined, source)) continue;
      if (prior) remove(prior);
      const feed = makeFeed(
        source,
        prior?.snapshot ?? (source.initial ? initial : null),
      );
      feeds.set(source.workspaceId, feed);
      publish(feed, "syncing");
      pending.add(feed);
    }
    pump();
  };
  const discover = () => {
    if (!live()) return;
    discoveryPending = true;
    if (discovering) return;
    discovering = true;
    void (async () => {
      try {
        while (discoveryPending && live()) {
          discoveryPending = false;
          try {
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
            mode = "scoped";
            remove(legacy);
            reconcile(sources);
          } catch {
            if (live() && mode === "unknown") publish(legacy, "unavailable");
          }
        }
      } finally {
        discovering = false;
      }
    })();
  };
  return () => {
    for (const feed of feeds.values()) {
      feed.blocked = false;
      pending.add(feed);
    }
    discover();
    pump();
  };
};

export const workspaceItemReplica = (
  accountId: string,
): Stream.Stream<Update> =>
  Stream.callback<Update>((queue) =>
    Effect.gen(function* () {
      const session = readSessionChange();
      const current = () => session === readSessionChange();
      const controller = yield* Effect.acquireRelease(
        Effect.sync(() => new AbortController()),
        (controller) => Effect.sync(() => controller.abort()),
      );
      const emit = (update: Update) => Queue.offerUnsafe(queue, update);
      const primary = initialItemReplica(accountId, current);
      const cached = yield* Effect.promise(primary.load);
      if (!current() || controller.signal.aborted) return;
      if (cached) emit(cached);
      const check = syncWorkspaces(
        accountId,
        cached,
        primary,
        controller.signal,
        current,
        emit,
      );
      yield* Stream.runForEach(itemChecks(accountId), () => Effect.sync(check));
    }),
  ).pipe(
    Stream.changesWith((previous, next) => previous === next),
    Stream.takeUntil((update) => update === "session-expired"),
  );
