import { afterEach, beforeEach, expect, it, vi } from "@effect/vitest";
import { Effect } from "effect";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import {
  clearReplicaCaches,
  invalidateReplicaScope,
} from "./browser-replica-caches.ts";
import { browserCacheStore, requestResult } from "./replica-cache.ts";
import { cacheDocument, readCachedDocument } from "./file-document-cache.ts";
import {
  cacheImagePreview,
  readCachedImagePreview,
} from "./file-image-preview-cache.ts";
import type { FileDocument } from "./files-contract.ts";
import { onScopeRevoked, replicaScope } from "./replica-scope.ts";
import {
  itemCache,
  readInitialItemCache,
  readScopedItemCache,
  writeScopedItemCache,
} from "./item-cache.ts";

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
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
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

it("isolates equal records and cursors by viewer, workspace and grant", async () => {
  const initial = {
    workspaceId: crypto.randomUUID(),
    accessRevision: "a".repeat(32),
    initial: true,
  };
  const shared = {
    workspaceId: crypto.randomUUID(),
    accessRevision: "a".repeat(32),
    initial: false,
  };
  const rejoined = { ...shared, accessRevision: "b".repeat(32) };
  const contexts = [
    { account: "owner", source: initial, markdown: "# Initial" },
    { account: "owner", source: shared, markdown: "# Shared" },
    { account: "pilot", source: shared, markdown: "# Other viewer" },
  ];
  const file = {
    id: crypto.randomUUID(),
    revision: crypto.randomUUID(),
    previewType: "image/png" as const,
    size: 1,
  };
  const { file: documentFile } = cachedDocument(file, "");
  const signal = new AbortController().signal;
  const current = () => true;
  for (const { account, source, markdown } of contexts) {
    const scope = replicaScope(account, source);
    const index = { version: 7, source, items: [], relations: [] };
    await writeScopedItemCache(account, source, index, signal, current, false);
    await cacheDocument(scope, { file: documentFile, markdown }, 7, current);
    const lease = (await readCachedImagePreview(scope, file, current))!;
    await cacheImagePreview(
      scope,
      file,
      new Blob([markdown.slice(-1)], { type: file.previewType }),
      7,
      lease.generation,
      current,
    );
  }
  expect((await readInitialItemCache("owner"))?.source).toEqual(initial);
  expect(await readInitialItemCache("pilot")).toBeNull();
  for (const { account, source, markdown } of contexts) {
    const scope = replicaScope(account, source);
    expect((await readScopedItemCache(account, source))?.version).toBe(7);
    expect(await readCachedDocument(scope, file.id, file.revision)).toBe(
      markdown,
    );
    expect(
      await (await readCachedImagePreview(scope, file, current))?.body?.text(),
    ).toBe(markdown.slice(-1));
  }

  const original = replicaScope("owner", shared);
  const oldLease = (await readCachedImagePreview(original, file, current))!;
  const invalidated = vi.fn();
  const unwatch = onScopeRevoked(original, invalidated);
  await invalidateReplicaScope("owner", shared);
  expect(invalidated).toHaveBeenCalledOnce();
  unwatch();
  await cacheDocument(
    original,
    { file: documentFile, markdown: "# Late write" },
    8,
    current,
  );
  await cacheImagePreview(
    original,
    file,
    new Blob(["!"], { type: file.previewType }),
    8,
    oldLease.generation,
    current,
  );
  await writeScopedItemCache(
    "owner",
    shared,
    { source: shared, version: 8, items: [], relations: [] },
    signal,
    current,
    false,
  );
  expect(await readScopedItemCache("owner", shared)).toBeNull();
  expect(await readCachedDocument(original, file.id, file.revision)).toBeNull();
  expect(await readCachedImagePreview(original, file, current)).toBeNull();
  const joined = replicaScope("owner", rejoined);
  expect(await readCachedDocument(joined, file.id, file.revision)).toBeNull();
  expect(
    (await readCachedImagePreview(joined, file, current))?.body,
  ).toBeNull();
  expect((await readScopedItemCache("owner", initial))?.version).toBe(7);
  expect((await readScopedItemCache("pilot", shared))?.version).toBe(7);
  await Effect.runPromise(clearReplicaCaches("owner"));
  expect(await readScopedItemCache("pilot", shared)).toBeNull();
  expect((await readScopedItemCache("owner", initial))?.version).toBe(7);
  await Effect.runPromise(clearReplicaCaches());
  expect(await readInitialItemCache("owner")).toBeNull();
  expect(
    await readCachedDocument(
      replicaScope("owner", initial),
      file.id,
      file.revision,
    ),
  ).toBeNull();
});

const cachedDocument = (
  { id, revision }: { id: string; revision: string },
  markdown: string,
): FileDocument => ({
  file: {
    id,
    revision,
    name: "Draft.md",
    mediaType: "text/markdown",
    size: 1,
    authored: true,
    previewType: null,
    tagIds: [],
    createdAt: 0,
    updatedAt: 0,
  },
  markdown,
});

it("moves a legacy private body only to the authorized initial partition", async () => {
  const initial = {
    workspaceId: crypto.randomUUID(),
    accessRevision: "c".repeat(32),
    initial: true,
  };
  const extra = {
    ...initial,
    workspaceId: crypto.randomUUID(),
    initial: false,
  };
  const file = { id: crypto.randomUUID(), revision: crypto.randomUUID() };
  const legacy = { version: 7, items: [], relations: [] };
  const signal = new AbortController().signal;
  const current = () => true;
  await itemCache.write("owner", legacy, signal);
  await cacheDocument(
    "owner",
    cachedDocument(file, "Private legacy body"),
    7,
    current,
  );
  await writeScopedItemCache(
    "owner",
    extra,
    { ...legacy, source: extra },
    signal,
    current,
    false,
  );
  expect(await readInitialItemCache("owner")).toEqual(legacy);
  expect(
    await readCachedDocument(
      replicaScope("owner", extra),
      file.id,
      file.revision,
    ),
  ).toBeNull();
  await writeScopedItemCache(
    "owner",
    initial,
    { ...legacy, source: initial },
    signal,
    current,
    true,
  );
  expect(await itemCache.read("owner")).toBeNull();
  expect(await readInitialItemCache("owner")).toEqual({
    ...legacy,
    source: initial,
  });
  expect(
    await readCachedDocument(
      replicaScope("owner", initial),
      file.id,
      file.revision,
    ),
  ).toBe("Private legacy body");
  expect(
    await readCachedDocument(
      replicaScope("pilot", initial),
      file.id,
      file.revision,
    ),
  ).toBeNull();
});
