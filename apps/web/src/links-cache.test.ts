import { afterEach, beforeEach, expect, it, vi } from "@effect/vitest";
import { IDBFactory } from "fake-indexeddb";
import { cacheConfirmedLinks, readCachedLinks } from "./links-cache.ts";

const account = "owner";
const other = "other";
const snapshot = {
  sequence: 2,
  links: [{ id: "link", url: "https://example.com", savedAt: 1 }],
};

const requestResult = <A>(request: IDBRequest<A>) =>
  new Promise<A>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const accessStoredLinks = async <A>(
  mode: IDBTransactionMode,
  use: (store: IDBObjectStore) => IDBRequest<A>,
) => {
  const request = indexedDB.open("orumai-saved-links-v1", 1);
  request.onupgradeneeded = () =>
    request.result.createObjectStore("collections");
  const db = await requestResult(request);
  try {
    return await requestResult(
      use(db.transaction("collections", mode).objectStore("collections")),
    );
  } finally {
    db.close();
  }
};

const storedLinks = (id: string) =>
  accessStoredLinks("readonly", (store) => store.get(id));

const seedLinks = (id: string, value: unknown) =>
  accessStoredLinks("readwrite", (store) => store.put(value, id));

const confirm = (id: string, value: typeof snapshot) =>
  cacheConfirmedLinks(id, value, new AbortController().signal);

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
});

afterEach(() => vi.unstubAllGlobals());

it("restores legacy snapshots and tags subsequent writes with the cache version", async () => {
  await seedLinks(account, snapshot);
  expect(await readCachedLinks(account)).toEqual(snapshot);

  const newer = { ...snapshot, sequence: 3 };
  await confirm(account, newer);
  await confirm(account, snapshot);
  expect(await storedLinks(account)).toEqual({ ...newer, cacheVersion: 1 });
  expect(await readCachedLinks(account)).toEqual(newer);
});

it.each([
  { ...snapshot, cacheVersion: 0 },
  { ...snapshot, cacheVersion: 1, links: "corrupt" },
])(
  "evicts an unusable snapshot for just the affected account",
  async (entry) => {
    await seedLinks(account, entry);
    await confirm(other, snapshot);

    expect(await readCachedLinks(account)).toBeNull();
    expect(await storedLinks(account)).toBeUndefined();
    expect(await readCachedLinks(other)).toEqual(snapshot);
  },
);

it("can cache a fresh snapshot with a lower sequence than an outdated entry", async () => {
  await seedLinks(account, { ...snapshot, sequence: 100, cacheVersion: 0 });
  await confirm(account, snapshot);
  expect(await readCachedLinks(account)).toEqual(snapshot);
});

it("leaves a newer cache version available to a newer tab", async () => {
  const future = { cacheVersion: 2, records: [] };
  await seedLinks(account, future);

  expect(await readCachedLinks(account)).toBeNull();
  await confirm(account, snapshot);
  expect(await storedLinks(account)).toEqual(future);
});
