import { Schema } from "effect";
import { LinksSnapshot } from "./links-sync-contract.ts";

const databaseName = "orumai-saved-links-v1";
const collection = "collections";
const decodeSnapshot = Schema.decodeUnknownOption(LinksSnapshot);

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
  withStore("readonly", async (store) => {
    const snapshot = decodeSnapshot(await requestResult(store.get(accountId)));
    return snapshot._tag === "Some" ? snapshot.value : null;
  });

export const cacheConfirmedLinks = (
  accountId: string,
  snapshot: LinksSnapshot,
  signal: AbortSignal,
) =>
  withStore("readwrite", async (store) => {
    const cached = decodeSnapshot(await requestResult(store.get(accountId)));
    if (
      signal.aborted ||
      (cached._tag === "Some" && cached.value.sequence >= snapshot.sequence)
    )
      return;
    await requestResult(store.put(snapshot, accountId));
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
