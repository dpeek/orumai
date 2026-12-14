import { afterEach, beforeEach, expect, it, vi } from "@effect/vitest";
import { Effect } from "effect";
import { IDBFactory } from "fake-indexeddb";
import { clearReplicaCaches } from "./browser-replica-caches.ts";
import { browserCacheStore, requestResult } from "./replica-cache.ts";
import { itemCache } from "./item-cache.ts";

const accounts = ["owner", "pilot"];
const stores = {
  "orumai-saved-links-v1": (account: string) => [
    [account, { cacheVersion: 1, sequence: 1, links: [] }],
  ],
  "orumai-files-index": (account: string) => [
    [account, { cacheVersion: 2, version: 1, files: [], tags: [] }],
  ],
  "orumai-item-index": (account: string) => [
    [account, { cacheVersion: 4, version: 1, items: [], relations: [] }],
    [
      [account],
      {
        generation: "fixture",
        version: 1,
        entries: [{ taskId: "task", imageId: "image", body: new Blob() }],
        invalidations: {},
      },
    ],
  ],
  "orumai-tasks": (account: string) => [
    [account, { cacheVersion: 1, version: 1, tasks: [], tags: [] }],
    [
      [account],
      {
        generation: "fixture",
        entries: [{ taskId: "task", imageId: "image", body: new Blob() }],
        invalidations: {},
      },
    ],
  ],
  "orumai-file-documents": (account: string) => [
    [[account, "deleted"], 1],
    [
      [account, "document", "revision"],
      { cacheVersion: 1, markdown: "# Fixture", indexVersion: 1 },
    ],
  ],
  "orumai-file-image-previews": (account: string) => [
    [[account], { generation: "fixture", version: 1, access: 1 }],
    [
      [account, "image", "revision"],
      {
        body: new Blob(["fixture"], { type: "image/png" }),
        version: 1,
        access: 1,
      },
    ],
  ],
} satisfies Record<string, (account: string) => [IDBValidKey, unknown][]>;

const cachedKeys = (name: string) =>
  browserCacheStore(name)("readonly", (store) =>
    requestResult(store.getAllKeys()),
  );

beforeEach(async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  await Promise.all(
    Object.entries(stores).map(([name, entries]) =>
      browserCacheStore(name)("readwrite", async (store) => {
        await Promise.all(
          accounts.flatMap((account) =>
            entries(account).map(([key, value]) =>
              requestResult(store.put(value, key)),
            ),
          ),
        );
      }),
    ),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("retains only the confirmed account and clears every partition at sign-out", async () => {
  await Effect.runPromise(clearReplicaCaches("pilot"));
  for (const [name, entries] of Object.entries(stores))
    expect(await cachedKeys(name)).toEqual(
      entries("pilot").map(([key]) => key),
    );

  await Effect.runPromise(clearReplicaCaches());
  for (const name of Object.keys(stores))
    expect(await cachedKeys(name)).toEqual([]);
});

const legacyIndexes = [
  "orumai-saved-links-v1",
  "orumai-files-index",
  "orumai-tasks",
] as const;

it.each(legacyIndexes)(
  "retains the signed-in account's %s without database enumeration",
  async (name) => {
    const legacy = browserCacheStore(name);
    const snapshot = { cacheVersion: 100, privateData: "older tab" };
    await legacy("readwrite", (store) =>
      requestResult(store.put(snapshot, "owner")),
    );
    vi.spyOn(indexedDB, "databases").mockRejectedValue(
      new Error("Unavailable"),
    );
    await Effect.runPromise(clearReplicaCaches("owner"));
    expect(await cachedKeys(name)).toEqual(
      stores[name]("owner").map(([key]) => key),
    );
    expect(
      await legacy("readonly", (store) => requestResult(store.get("owner"))),
    ).toEqual(snapshot);
    await Effect.runPromise(clearReplicaCaches());
    expect(await cachedKeys(name)).toEqual([]);
  },
);

it("does not create retired stores on fresh installations", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  await Effect.runPromise(clearReplicaCaches("owner"));
  await Effect.runPromise(clearReplicaCaches());
  const names = (await indexedDB.databases()).map(({ name }) => name);
  for (const name of legacyIndexes) expect(names).not.toContain(name);
});

it("rebuilds pre-Tasks item caches at the same cursor without altering the legacy Tasks store", async () => {
  expect(await itemCache.read("owner")).toBeNull();
  const signal = new AbortController().signal;
  const index = { version: 1, tasksVersion: 0, items: [], relations: [] };
  await itemCache.write("owner", index, signal);
  expect(await itemCache.read("owner")).toEqual(index);
  expect(await cachedKeys("orumai-tasks")).toEqual([
    "owner",
    "pilot",
    ["owner"],
    ["pilot"],
  ]);
});

it("still clears the other stores when opening the Files index rejects cleanup", async () => {
  const open = indexedDB.open.bind(indexedDB);
  const attempt = vi
    .spyOn(indexedDB, "open")
    .mockImplementation((name, version) => {
      if (name === "orumai-files-index")
        throw new Error("Files cache unavailable");
      return open(name, version);
    });

  await Effect.runPromise(clearReplicaCaches());
  expect(attempt).toHaveBeenCalledWith("orumai-files-index", 1);
  attempt.mockRestore();
  for (const name of Object.keys(stores))
    expect(await cachedKeys(name)).toEqual(
      name === "orumai-files-index" ? accounts : [],
    );
});
