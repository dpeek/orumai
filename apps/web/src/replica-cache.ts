import { Option, Schema } from "effect";

const collection = "collections";
const decodeVersion = Schema.decodeUnknownOption(
  Schema.Struct({ cacheVersion: Schema.optionalKey(Schema.Natural) }),
);

export const requestResult = <A>(request: IDBRequest<A>) =>
  new Promise<A>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

export const browserCacheStore = (databaseName: string) => {
  const open = () => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore(collection);
    return requestResult(request);
  };

  const withStore = async <A>(
    mode: IDBTransactionMode,
    use: (store: IDBObjectStore) => Promise<A>,
  ) => {
    const db = await open();
    try {
      const transaction = db.transaction(collection, mode);
      const completed = new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error);
      });
      const [result] = await Promise.all([
        use(transaction.objectStore(collection)),
        completed,
      ]);
      return result;
    } finally {
      db.close();
    }
  };

  return withStore;
};

export const createReplicaCache = <A extends object>({
  databaseName,
  cacheVersion,
  previousCacheVersion,
  schema,
  versionOf,
  mergeEqualVersion,
  sameVersionDomain,
  sidecar,
  viewerOfKey,
}: {
  databaseName: string;
  cacheVersion: number;
  previousCacheVersion?: number;
  schema: Schema.Decoder<A>;
  versionOf: (snapshot: A) => number;
  mergeEqualVersion?: (cached: A, incoming: A) => A;
  sameVersionDomain?: (cached: A, incoming: A) => boolean;
  viewerOfKey?: (key: IDBValidKey) => unknown;
  sidecar?: {
    key: (accountId: string) => IDBValidKey;
    reconcile: (
      store: IDBObjectStore,
      accountId: string,
      snapshot: A,
    ) => Promise<unknown>;
  };
}) => {
  const decodeSnapshot = Schema.decodeUnknownOption(schema);
  const decodeCachedSnapshot = (value: unknown) => {
    const decoded = decodeVersion(value);
    const version =
      decoded._tag === "Some" ? (decoded.value.cacheVersion ?? null) : null;
    return {
      newerVersion: version !== null && version > cacheVersion,
      snapshot:
        version === cacheVersion || version === previousCacheVersion
          ? Option.getOrNull(decodeSnapshot(value))
          : null,
    };
  };

  const withStore = browserCacheStore(databaseName);
  const readInStore = async (store: IDBObjectStore, accountId: string) =>
    decodeCachedSnapshot(await requestResult(store.get(accountId))).snapshot;

  const read = (accountId: string) =>
    withStore("readwrite", async (store) => {
      const value: unknown = await requestResult(store.get(accountId));
      const { snapshot, newerVersion } = decodeCachedSnapshot(value);
      if (value !== undefined && snapshot === null && !newerVersion)
        await requestResult(store.delete(accountId));
      return snapshot;
    });

  const write = (
    accountId: string,
    snapshot: A,
    signal: AbortSignal,
    isCurrent = () => true,
    keysToRetire: readonly IDBValidKey[] = [],
    initialKey?: IDBValidKey,
    replace?: (cached: A) => boolean,
  ) =>
    withStore("readwrite", async (store) => {
      const cached = decodeCachedSnapshot(
        await requestResult(store.get(accountId)),
      );
      if (signal.aborted || !isCurrent() || cached.newerVersion) return;
      if (cached.snapshot && !replace?.(cached.snapshot)) {
        if (sameVersionDomain && !sameVersionDomain(cached.snapshot, snapshot))
          return;
        const stored = versionOf(cached.snapshot);
        const incoming = versionOf(snapshot);
        if (stored > incoming) return;
        if (stored === incoming) {
          if (!mergeEqualVersion) return;
          snapshot = mergeEqualVersion(cached.snapshot, snapshot);
          if (snapshot === cached.snapshot) return;
        }
      }
      if (sidecar) {
        const value = await sidecar.reconcile(store, accountId, snapshot);
        if (signal.aborted || !isCurrent()) return;
        if (value !== undefined) store.put(value, sidecar.key(accountId));
      }
      await requestResult(store.put({ ...snapshot, cacheVersion }, accountId));
      if (initialKey) store.put(accountId, initialKey);
      for (const key of keysToRetire) store.delete(key);
      return cached.snapshot;
    });

  const clear = (keep?: string) =>
    withStore("readwrite", async (store) => {
      if (keep === undefined) {
        await requestResult(store.clear());
        return;
      }
      const keys = await requestResult(store.getAllKeys());
      await Promise.all(
        keys
          .filter(
            (key) =>
              viewerOfKey?.(key) !== keep &&
              key !== keep &&
              (!sidecar || indexedDB.cmp(key, sidecar.key(keep)) !== 0),
          )
          .map((key) => requestResult(store.delete(key))),
      );
    });

  return { read, write, clear, withStore, readInStore };
};

export const moveCachePrefix = (
  withStore: ReturnType<typeof browserCacheStore>,
  from: string,
  to: string,
  current: () => boolean,
) =>
  withStore("readwrite", async (store) => {
    const range = IDBKeyRange.bound([from], [from, []], false, true);
    const keys = await requestResult(store.getAllKeys(range));
    for (const key of keys) {
      if (!Array.isArray(key) || !current()) return;
      const target = [to, ...key.slice(1)];
      const [value, existing] = await Promise.all([
        requestResult(store.get(key)),
        requestResult(store.get(target)),
      ]);
      if (!current()) return;
      if (existing === undefined) store.put(value, target);
      store.delete(key);
    }
  });
