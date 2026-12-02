import { Option, Schema } from "effect";
import { LinksSnapshot } from "./links-sync-contract.ts";

const databaseName = "orumai-saved-links-v1";
const collection = "collections";
// Bump for incompatible cache changes, including ones that still decode.
const cacheVersion = 1;
const legacyCacheVersion = 1;
const decodeSnapshot = Schema.decodeUnknownOption(LinksSnapshot);
const decodeVersion = Schema.decodeUnknownOption(
  Schema.Struct({ cacheVersion: Schema.optionalKey(Schema.Natural) }),
);

const decodeCachedLinks = (value: unknown) => {
  const decoded = decodeVersion(value);
  const version =
    decoded._tag === "Some"
      ? (decoded.value.cacheVersion ?? legacyCacheVersion)
      : null;
  return {
    newerVersion: version !== null && version > cacheVersion,
    snapshot:
      version === cacheVersion ? Option.getOrNull(decodeSnapshot(value)) : null,
  };
};

const requestResult = <A>(request: IDBRequest<A>) =>
  new Promise<A>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const open = () => {
  const request = indexedDB.open(databaseName, 1);
  request.onupgradeneeded = () => request.result.createObjectStore(collection);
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

export const readCachedLinks = (accountId: string) =>
  withStore("readwrite", async (store) => {
    const value: unknown = await requestResult(store.get(accountId));
    const { snapshot, newerVersion } = decodeCachedLinks(value);
    if (value !== undefined && snapshot === null && !newerVersion)
      await requestResult(store.delete(accountId));
    return snapshot;
  });

export const cacheConfirmedLinks = (
  accountId: string,
  snapshot: LinksSnapshot,
  signal: AbortSignal,
) =>
  withStore("readwrite", async (store) => {
    const cached = decodeCachedLinks(await requestResult(store.get(accountId)));
    if (
      signal.aborted ||
      cached.newerVersion ||
      (cached.snapshot !== null &&
        cached.snapshot.sequence >= snapshot.sequence)
    )
      return;
    await requestResult(store.put({ ...snapshot, cacheVersion }, accountId));
  });

export const clearCachedLinks = (keep?: string) =>
  withStore("readwrite", async (store) => {
    if (keep === undefined) {
      await requestResult(store.clear());
      return;
    }
    const keys = await requestResult(store.getAllKeys());
    await Promise.all(
      keys
        .filter((key) => key !== keep)
        .map((key) => requestResult(store.delete(key))),
    );
  });
