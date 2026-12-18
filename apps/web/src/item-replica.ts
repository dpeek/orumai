import { Effect, Queue, Schema, Stream } from "effect";
import { readSessionChange } from "./browser-session-change.ts";
import {
  directoryItemsFormat,
  isCatalogFormat,
  isWorkspaceItemsFormat,
  itemChangesApi,
  itemCursor,
  itemFormatOffer,
  type ItemIndex,
  ItemPage,
  type ItemSourceRef,
  itemsAccountHeader,
  itemsAcceptFormatHeader,
  itemsFormat,
  itemsFormatHeader,
} from "./item-sync-contract.ts";
import { itemCache, replaceReplayedItemCache } from "./item-cache.ts";
import { filesFromItems } from "./item-files.ts";
import { reconcileFileCaches } from "./file-item-caches.ts";
import { replayItems } from "./item-replay.ts";
export { itemCache, replayItems };

export const decodeItemPage = Schema.decodeUnknownSync(ItemPage);

export const readLegacyItemPage = async (
  accountId: string,
  version: number,
  signal: AbortSignal,
) => {
  const response = await fetch(`${itemChangesApi}?after=${version}`, {
    headers: {
      [itemsAccountHeader]: accountId,
      [itemsAcceptFormatHeader]: itemFormatOffer(directoryItemsFormat),
      [itemsFormatHeader]: itemsFormat,
    },
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    cache: "no-store",
  });
  if (response.status === 401 || response.status === 403)
    return "session-expired" as const;
  if (!response.ok) throw new Error("Could not sync items");
  const format = response.headers.get(itemsFormatHeader);
  if (isWorkspaceItemsFormat(format))
    throw new Error("Invalid account item format");
  return {
    format,
    current: format === itemsFormat || isCatalogFormat(format),
    page: decodeItemPage(await response.json()),
  };
};

const readChanges = async (
  accountId: string,
  confirmed: ItemIndex | null,
  signal: AbortSignal,
) => {
  const replay = replayItems(confirmed);
  let step = replay.next();
  while (!step.done) {
    const result = await readLegacyItemPage(accountId, step.value, signal);
    signal.throwIfAborted();
    if (typeof result === "string") return result;
    step = replay.next(result);
  }
  return step.value;
};

const refreshes = new EventTarget();

export const refreshItems = (
  accountId: string,
  source?: { workspaceId: string; accessRevision?: string },
): void => {
  const detail: ItemSourceRef | undefined = source?.accessRevision
    ? { workspaceId: source.workspaceId, accessRevision: source.accessRevision }
    : undefined;
  refreshes.dispatchEvent(new CustomEvent(accountId, { detail }));
};

const accessChecks = new EventTarget();
export const recheckItemAccess = (accountId: string, workspaceId?: string) =>
  accessChecks.dispatchEvent(
    new CustomEvent(accountId, { detail: workspaceId }),
  );

export const onItemAccessCheck = (
  accountId: string,
  signal: AbortSignal,
  check: (workspaceId?: string) => void,
) => {
  accessChecks.addEventListener(
    accountId,
    (event) => check((event as CustomEvent<string | undefined>).detail),
    { signal },
  );
  window.addEventListener?.("offline", () => check(), { signal });
  window.addEventListener?.(
    "pageshow",
    (event) => {
      if (event.persisted) check();
    },
    { signal },
  );
};

export const itemChecks = (accountId: string) =>
  Stream.callback<readonly ItemSourceRef[] | undefined>(
    (queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          // A write response and its WebSocket notification often arrive
          // together. Group them without postponing checks on a busy account.
          let pending: ReturnType<typeof setTimeout> | undefined;
          let sources: Map<string, ItemSourceRef> | undefined = new Map();
          const schedule = (source?: ItemSourceRef) => {
            if (source) sources?.set(itemCursor(source, 0), source);
            else sources = undefined;
            pending ??= setTimeout(() => {
              pending = undefined;
              const batch = sources && [...sources.values()];
              sources = new Map();
              Queue.offerUnsafe(queue, batch);
            }, 32);
          };
          const refresh = (event: Event) =>
            schedule((event as CustomEvent<ItemSourceRef | undefined>).detail);
          const check = () => schedule();
          refreshes.addEventListener(accountId, refresh);
          const timer = window.setInterval(() => {
            if (document.visibilityState === "visible") check();
          }, 30_000);
          window.addEventListener?.("online", check);
          check();
          return () => {
            refreshes.removeEventListener(accountId, refresh);
            window.removeEventListener?.("online", check);
            clearTimeout(pending);
            window.clearInterval(timer);
          };
        }),
        (stop) => Effect.sync(stop),
      ),
    // During a download we only need to remember that another check is due.
    { bufferSize: 1, strategy: "dropping" },
  );

export type ItemReplicaUpdate = ItemIndex | "session-expired" | "unavailable";

export const initialItemReplica = (
  accountId: string,
  current: () => boolean,
) => {
  let files: ReturnType<typeof filesFromItems> = null;
  return {
    async load() {
      const confirmed = await itemCache.read(accountId).catch(() => null);
      if (!current()) return null;
      files = filesFromItems(confirmed);
      if (files)
        void reconcileFileCaches(accountId, null, files, current).catch(
          () => {},
        );
      return confirmed;
    },
    async save(
      next: ItemIndex,
      signal: AbortSignal,
      previous: ItemIndex | null,
    ) {
      await itemCache
        .write(
          accountId,
          next,
          signal,
          current,
          [],
          undefined,
          replaceReplayedItemCache(previous, next),
        )
        .catch(() => {});
      if (!current() || signal.aborted) return;
      const after = filesFromItems(next);
      if (after && (!files || files.version < after.version)) {
        const before = files;
        files = after;
        void reconcileFileCaches(accountId, before, after, current).catch(
          () => {},
        );
      }
    },
  };
};

export const itemReplica = (
  accountId: string,
): Stream.Stream<ItemReplicaUpdate> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const session = readSessionChange();
      const current = () => session === readSessionChange();
      const replica = initialItemReplica(accountId, current);
      let confirmed = yield* Effect.promise(replica.load);
      if (!current()) return Stream.empty;
      return itemChecks(accountId).pipe(
        Stream.mapEffect(() =>
          Effect.promise(async (signal): Promise<ItemReplicaUpdate | null> => {
            if (!current()) return null;
            const next = await readChanges(accountId, confirmed, signal).catch(
              () => "unavailable" as const,
            );
            if (!current() || signal.aborted) return null;
            if (typeof next === "string" || next === confirmed) return next;
            await replica.save(next, signal, confirmed);
            if (!current() || signal.aborted) return null;
            confirmed = next;
            return next;
          }),
        ),
        Stream.prepend([confirmed]),
        Stream.filter((update) => update !== null),
        Stream.changesWith((previous, next) => previous === next),
        Stream.takeUntil((update) => update === "session-expired"),
      );
    }),
  );
