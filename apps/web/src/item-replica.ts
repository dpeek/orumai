import { Effect, Queue, Schema, Stream } from "effect";
import { readSessionChange } from "./browser-session-change.ts";
import type { ItemEdge } from "./item-relations-contract.ts";
import {
  directoryItemsFormat,
  hasDirectoryProjection,
  isCatalogFormat,
  isWorkspaceItemsFormat,
  itemChangesApi,
  itemCursor,
  itemFormatOffer,
  type ItemIndex,
  ItemPage,
  type ItemPair,
  type ItemSourceRef,
  itemsAccountHeader,
  itemsAcceptFormatHeader,
  itemsFormat,
  itemsFormatHeader,
  mergeCollectionVersion,
  withoutContactDetails,
} from "./item-sync-contract.ts";
import { itemCache, replaceReplayedItemCache } from "./item-cache.ts";
import { filesFromItems } from "./item-files.ts";
import { reconcileFileCaches } from "./file-item-caches.ts";
import { contactsFromItems } from "./item-contacts.ts";
export { itemCache };

export const decodeItemPage = Schema.decodeUnknownSync(ItemPage);
const pairKey = ({ firstId, secondId }: ItemPair) => `${firstId}:${secondId}`;
const edgeKey = ({ kind, sourceId, targetId }: ItemEdge) =>
  `${kind}:${sourceId}:${targetId}`;
const copyIndex = (index: ItemIndex | null) => ({
  items: new Map(index?.items.map((item) => [item.id, item])),
  relations: new Map(index?.relations.map((pair) => [pairKey(pair), pair])),
  edges: new Map(index?.edges?.map((edge) => [edgeKey(edge), edge])),
});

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

export function* replayItems(
  confirmed: ItemIndex | null,
  expectedFormat?: string | null,
): Generator<
  number,
  ItemIndex,
  { current: boolean; format: string | null; page: ItemPage }
> {
  let version = confirmed?.version ?? 0;
  let linksComplete: boolean | undefined;
  let tagsComplete: boolean | undefined;
  let projectsComplete: boolean | undefined;
  let filesVersion: number | null | undefined;
  let tasksVersion: number | null | undefined;
  let contactsCount: number | null | undefined;
  let responseFormat = expectedFormat;
  let catalogFormat: ItemIndex["format"];
  // Old workers can still send a tag and its item on separate pages. Check
  // for disagreement only after the whole download. Only items own data.
  const legacyTags = new Map<string, string | null>();
  let draft: ReturnType<typeof copyIndex> | undefined;
  while (true) {
    // During a rolling update an earlier page can contain only summaries.
    // Never certify it with the counters from a newer worker's final page.
    const { current, format, page } = yield version;
    if (responseFormat !== undefined && format !== responseFormat)
      throw new Error("Item format changed between pages");
    responseFormat = format;
    catalogFormat = isCatalogFormat(format)
      ? itemFormatOffer(format)
      : undefined;
    if (confirmed && confirmed.format !== catalogFormat)
      return yield* replayItems(null, format);
    if (!page.more) {
      linksComplete = page.linksComplete;
      tagsComplete = page.tagsComplete;
      projectsComplete = page.projectsComplete;
      filesVersion = page.filesVersion;
      tasksVersion = page.tasksVersion;
      if (hasDirectoryProjection(format)) {
        contactsCount = page.contactsCount ?? null;
        // Repair an incomplete download from zero after a new publication.
        // An idle check may invalidate an index, but cannot fill its gaps.
        if (confirmed?.contactsCount === null && contactsCount !== null) {
          if (page.version > confirmed.version)
            return yield* replayItems(null, format);
          contactsCount = null;
        }
      }
      // An older worker omitted collection details. Rebuild once when a
      // current worker becomes available, including on an idle poll.
      if (
        confirmed &&
        confirmed.version > 0 &&
        ((confirmed.projectsComplete === undefined &&
          (current || projectsComplete !== undefined)) ||
          (confirmed.filesVersion === undefined &&
            (current || filesVersion !== undefined)) ||
          (confirmed.tasksVersion === undefined &&
            (current || tasksVersion !== undefined)))
      )
        return yield* replayItems(null, format);
    }
    if (!page.changes.length && !page.more && page.version === version) {
      if (!draft && confirmed && version > 0) {
        // Idle counters can advance a complete snapshot but cannot repair gaps.
        projectsComplete =
          confirmed.projectsComplete === false
            ? false
            : (projectsComplete ?? confirmed.projectsComplete);
        filesVersion = mergeCollectionVersion(
          confirmed.filesVersion,
          filesVersion,
        );
        tasksVersion = mergeCollectionVersion(
          confirmed.tasksVersion,
          tasksVersion,
        );
      }
      if (
        confirmed &&
        !draft &&
        confirmed.projectsComplete === projectsComplete &&
        confirmed.contactsCount === contactsCount &&
        confirmed.filesVersion === filesVersion &&
        confirmed.tasksVersion === tasksVersion &&
        (tagsComplete === undefined ||
          confirmed.tagsComplete === tagsComplete) &&
        (linksComplete === undefined ||
          confirmed.linksComplete === linksComplete)
      )
        return confirmed;
      if (!draft) {
        tagsComplete ??= confirmed?.tagsComplete;
        linksComplete ??= confirmed?.linksComplete;
      }
      draft ??= copyIndex(confirmed);
      break;
    }
    if (!page.changes.length || page.version <= version)
      throw new Error("Invalid item change cursor");

    // Copy only on a real change. A failed page discards the whole draft.
    draft ??= copyIndex(confirmed);
    for (const change of page.changes) {
      if (change.kind === "related") {
        const { firstId, secondId } = change;
        if (change.linked)
          draft.relations.set(pairKey(change), { firstId, secondId });
        else draft.relations.delete(pairKey(change));
      } else if (change.kind === "dependency") {
        const { linked, ...edge } = change;
        if (linked) draft.edges.set(edgeKey(edge), edge);
        else draft.edges.delete(edgeKey(edge));
      } else if (change.kind === "item") {
        if (change.value) {
          if (change.value.id !== change.id)
            throw new Error("Invalid item change key");
          draft.items.set(change.id, change.value);
        } else draft.items.delete(change.id);
      } else {
        legacyTags.set(change.id, change.value?.name ?? null);
      }
    }
    version = page.version;
    if (!page.more) break;
  }
  if (!draft) return confirmed ?? { version, items: [], relations: [] };
  for (const [id, name] of legacyTags) {
    const item = draft.items.get(id);
    if ((item?.kind === "tag" ? item.title : null) !== name) {
      tagsComplete = false;
      break;
    }
  }
  const index: ItemIndex = {
    version,
    ...(catalogFormat === undefined ? {} : { format: catalogFormat }),
    ...(linksComplete === undefined ? {} : { linksComplete }),
    ...(tagsComplete === undefined ? {} : { tagsComplete }),
    ...(projectsComplete === undefined ? {} : { projectsComplete }),
    ...(contactsCount === undefined ? {} : { contactsCount }),
    ...(filesVersion === undefined ? {} : { filesVersion }),
    ...(tasksVersion === undefined ? {} : { tasksVersion }),
    items: [...draft.items.values()],
    relations: [...draft.relations.values()],
    ...(draft.edges.size ? { edges: [...draft.edges.values()] } : {}),
  };
  if (contactsCount !== undefined && !contactsFromItems(index))
    return {
      ...index,
      contactsCount: null,
      items: withoutContactDetails(index.items),
    };
  return index;
}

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
