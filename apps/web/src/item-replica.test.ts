import { afterEach, beforeEach, expect, it, vi } from "@effect/vitest";
import { Effect, Stream } from "effect";
import { IDBFactory } from "fake-indexeddb";
import { contactsFromItems } from "./item-contacts.ts";
import { itemCache, itemReplica, refreshItems } from "./item-replica.ts";
import {
  catalogItemsFormat,
  directoryItemsFormat,
  itemChangesApi,
  itemFormatOffer,
  itemsAcceptFormatHeader,
  itemsAccountHeader,
  itemsFormat,
  itemsFormatHeader,
  type ItemChange,
  type ItemIndex,
} from "./item-sync-contract.ts";

import { browserCacheStore, requestResult } from "./replica-cache.ts";

const tagItem = ({ id, name }: { id: string; name: string }) => ({
  kind: "tag" as const,
  id,
  title: name,
  updatedAt: 0,
  tagIds: [],
});
const alpha = { id: crypto.randomUUID(), name: "alpha" };
const zulu = { id: crypto.randomUUID(), name: "Zulu" };
const task = {
  kind: "task",
  id: "00000000-0000-4000-8000-000000000001",
  title: "Draft",
  tagIds: [alpha.id],
  updatedAt: 1,
} as const;
const file = {
  kind: "file",
  id: "00000000-0000-4000-8000-000000000002",
  title: "Notes",
  tagIds: [],
  updatedAt: 2,
} as const;
const pair = { firstId: task.id, secondId: file.id };
const index: ItemIndex = {
  version: 10,
  items: [task, file],
  relations: [pair],
};
const page = (version: number, changes: ItemChange[] = [], more = false) =>
  Response.json({ version, changes, more });
const path = (version: number) => `${itemChangesApi}?after=${version}`;
const download = (count: number) =>
  Effect.runPromise(
    itemReplica("owner").pipe(Stream.take(count), Stream.runCollect),
  );

let poll: () => void;
beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("window", {
    setInterval: (tick: () => void) => {
      poll = tick;
    },
    clearInterval: vi.fn(),
  });
  vi.stubGlobal("document", { visibilityState: "visible" });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("publishes complete pages together and resumes item, tag and relationship edits at the cached cursor", async () => {
  const edited = { ...task, title: "Final", tagIds: [] };
  const request = vi
    .fn<(url: string, init: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(
      page(
        6,
        [
          { kind: "item", id: zulu.id, value: tagItem(zulu) },
          { kind: "item", id: task.id, value: task },
        ],
        true,
      ),
    )
    .mockResolvedValueOnce(
      page(10, [
        { kind: "item", id: alpha.id, value: tagItem(alpha) },
        { kind: "item", id: file.id, value: file },
        { kind: "related", ...pair, linked: true },
      ]),
    )
    .mockResolvedValueOnce(
      page(15, [
        { kind: "item", id: task.id, value: edited },
        { kind: "item", id: file.id, value: null },
        { kind: "item", id: alpha.id, value: null },
        { kind: "related", ...pair, linked: false },
      ]),
    );
  vi.stubGlobal("fetch", request);
  const first = {
    ...index,
    items: [tagItem(zulu), task, tagItem(alpha), file],
  };
  expect(await download(1)).toEqual([first]);
  expect(await itemCache.read("owner")).toEqual(first);
  const next = { version: 15, items: [tagItem(zulu), edited], relations: [] };
  expect(await download(2)).toEqual([first, next]);
  expect(await itemCache.read("owner")).toEqual(next);
  expect(await itemCache.read("pilot")).toBeNull();
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    path(0),
    path(6),
    path(10),
  ]);
  for (const [, init] of request.mock.calls) {
    expect(init.cache).toBe("no-store");
    expect(new Headers(init.headers).get(itemsAccountHeader)).toBe("owner");
    expect(new Headers(init.headers).get(itemsFormatHeader)).toBe(itemsFormat);
  }
});

it("rebuilds old catalog caches from zero without touching another account", async () => {
  const store = browserCacheStore("orumai-item-index");
  const old = { ...index, cacheVersion: 2, tags: [alpha, zulu] };
  await store("readwrite", async (db) => {
    await requestResult(db.put(old, "owner"));
    await requestResult(db.put(old, "other"));
  });
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      page(11, [{ kind: "item", id: alpha.id, value: tagItem(alpha) }]),
    );
  vi.stubGlobal("fetch", request);
  const [fresh] = await download(1);
  expect(request.mock.calls[0]![0]).toEqual(path(0));
  expect(fresh).toEqual({
    version: 11,
    items: [tagItem(alpha)],
    relations: [],
  });
  expect(
    await store("readonly", (db) => requestResult(db.get("owner"))),
  ).not.toHaveProperty("tags");
  expect(
    await store("readonly", (db) => requestResult(db.get("other"))),
  ).toEqual(old);
});

it("treats a missing projection as incomplete until a complete download catches up", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      page(2, [{ kind: "tag", id: alpha.id, value: alpha }]),
    )
    .mockResolvedValueOnce(
      Response.json({
        version: 3,
        changes: [{ kind: "item", id: file.id, value: file }],
        more: false,
        tagsComplete: false,
      }),
    )
    .mockResolvedValueOnce(
      page(4, [{ kind: "item", id: alpha.id, value: tagItem(alpha) }]),
    );
  vi.stubGlobal("fetch", request);
  const first = { version: 2, items: [], relations: [], tagsComplete: false };
  const second = { ...first, version: 3, items: [file] };
  expect(await download(1)).toEqual([first]);
  expect(await download(2)).toEqual([first, second]);
  expect(await download(2)).toEqual([
    second,
    { version: 4, items: [file, tagItem(alpha)], relations: [] },
  ]);
});

it("accepts an old server splitting a tag rename across pages without caching catalog entries", async () => {
  await itemCache.write("owner", index, new AbortController().signal);
  const tag = {
    kind: "tag",
    id: alpha.id,
    title: alpha.name,
    updatedAt: 0,
    tagIds: [],
  } as const;
  const link = {
    kind: "link",
    id: crypto.randomUUID(),
    title: "https://example.org",
    updatedAt: 7,
    tagIds: [],
  } as const;
  const renamed = { ...alpha, name: "Zulu Notes" };
  const updated = { ...tag, title: renamed.name, updatedAt: 13 };
  const request = vi
    .fn<(url: string) => Promise<Response>>()
    .mockResolvedValueOnce(
      page(12, [
        { kind: "item", id: tag.id, value: tag },
        { kind: "item", id: link.id, value: link },
      ]),
    )
    .mockResolvedValueOnce(
      page(13, [{ kind: "tag", id: tag.id, value: renamed }], true),
    )
    .mockResolvedValueOnce(
      page(14, [{ kind: "item", id: tag.id, value: updated }]),
    )
    .mockResolvedValueOnce(
      page(18, [
        { kind: "tag", id: tag.id, value: null },
        { kind: "item", id: tag.id, value: null },
        { kind: "item", id: link.id, value: null },
        { kind: "item", id: task.id, value: { ...task, tagIds: [] } },
      ]),
    );
  vi.stubGlobal("fetch", request);
  const added = { ...index, version: 12, items: [...index.items, tag, link] };
  const edited = {
    ...index,
    version: 14,
    items: [...index.items, updated, link],
  };
  const removed = {
    ...index,
    version: 18,
    items: [{ ...task, tagIds: [] }, file],
  };
  expect(await download(2)).toEqual([index, added]);
  expect(await download(2)).toEqual([added, edited]);
  expect(await download(2)).toEqual([edited, removed]);
  expect(await itemCache.read("owner")).toEqual(removed);
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    path(10),
    path(12),
    path(13),
    path(14),
  ]);
});

it("resumes an older cache and syncs directed dependencies independently of Related", async () => {
  await itemCache.write("owner", index, new AbortController().signal);
  const nextTask = { ...task, id: crypto.randomUUID(), title: "Review" };
  const related = { firstId: task.id, secondId: nextTask.id };
  const edge = {
    kind: "dependency",
    sourceId: nextTask.id,
    targetId: task.id,
  } as const;
  const reversed = { ...edge, sourceId: task.id, targetId: nextTask.id };
  const request = vi
    .fn<(url: string) => Promise<Response>>()
    .mockResolvedValueOnce(
      page(
        12,
        [
          { kind: "item", id: nextTask.id, value: nextTask },
          { kind: "related", ...related, linked: true },
        ],
        true,
      ),
    )
    .mockResolvedValueOnce(page(13, [{ ...edge, linked: true }]))
    .mockResolvedValueOnce(
      page(14, [{ kind: "related", ...related, linked: false }]),
    )
    .mockResolvedValueOnce(
      page(16, [
        { ...edge, linked: false },
        { ...reversed, linked: true },
      ]),
    )
    .mockResolvedValueOnce(page(17, [{ ...reversed, linked: false }]));
  vi.stubGlobal("fetch", request);
  const base = { ...index, items: [...index.items, nextTask] };
  const both = {
    ...base,
    version: 13,
    edges: [edge],
    relations: [pair, related],
  };
  const dependencyOnly = { ...base, version: 14, edges: [edge] };
  const flipped = { ...base, version: 16, edges: [reversed] };
  expect(await download(2)).toEqual([index, both]);
  expect(await itemCache.read("pilot")).toBeNull();
  expect(await download(2)).toEqual([both, dependencyOnly]);
  expect(await download(2)).toEqual([dependencyOnly, flipped]);
  expect(await download(2)).toEqual([flipped, { ...base, version: 17 }]);
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    path(10),
    path(12),
    path(13),
    path(14),
    path(16),
  ]);
});

it("resumes a pre-view cache and removes a linked saved view without losing its records", async () => {
  await itemCache.write("owner", index, new AbortController().signal);
  const id = "00000000-0000-4000-8000-000000000003";
  const view = {
    id,
    name: "Launch files",
    createdAt: 3,
    updatedAt: 4,
    revision: crypto.randomUUID(),
    definition: {
      source: "files",
      query: { category: "document", tagFilter: alpha.id },
      sort: "title",
      layout: "table",
      columns: ["name", "updated"],
      grouped: false,
    },
  } as const;
  const saved = {
    id,
    kind: "view",
    title: view.name,
    updatedAt: view.updatedAt,
    tagIds: [],
    view,
  } as const;
  const link = { firstId: task.id, secondId: id };
  const request = vi
    .fn<(url: string) => Promise<Response>>()
    .mockResolvedValueOnce(
      page(12, [
        { kind: "item", id, value: saved },
        { kind: "related", ...link, linked: true },
      ]),
    )
    .mockResolvedValueOnce(
      page(14, [
        { kind: "related", ...link, linked: false },
        { kind: "item", id, value: null },
      ]),
    );
  vi.stubGlobal("fetch", request);
  const added = {
    ...index,
    version: 12,
    items: [...index.items, saved],
    relations: [pair, link],
  };
  expect(await download(2)).toEqual([index, added]);
  expect(await download(2)).toEqual([added, { ...index, version: 14 }]);
  expect(request.mock.calls.map(([url]) => url)).toEqual([path(10), path(12)]);
});

it("discards an interrupted batch and reports failure once until the confirmed version is restored", async () => {
  await itemCache.write("owner", index, new AbortController().signal);
  const request = vi
    .fn<(url: string) => Promise<Response>>()
    .mockResolvedValueOnce(
      page(12, [{ kind: "item", id: task.id, value: null }], true),
    )
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(page(10, [], true))
    .mockResolvedValueOnce(page(10));
  vi.stubGlobal("fetch", request);
  const result = download(3);
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(await itemCache.read("owner")).toEqual(index);
  refreshItems("owner");
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3));
  poll();
  expect(await result).toEqual([index, "unavailable", index]);
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    path(10),
    path(12),
    path(10),
    path(10),
  ]);
});

it("combines a write confirmation and its workspace notification into one read", async () => {
  const request = vi
    .fn<() => Promise<Response>>()
    .mockResolvedValueOnce(page(0))
    .mockResolvedValueOnce(
      page(1, [{ kind: "item", id: file.id, value: file }]),
    )
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  vi.stubGlobal("fetch", request);
  const result = Effect.runPromise(Stream.runCollect(itemReplica("owner")));
  await vi.waitFor(async () =>
    expect(await itemCache.read("owner")).toBeTruthy(),
  );
  refreshItems("owner");
  await new Promise((resolve) => setTimeout(resolve, 0));
  refreshItems("owner");
  await vi.waitFor(async () =>
    expect((await itemCache.read("owner"))?.version).toBe(1),
  );
  expect(request).toHaveBeenCalledTimes(2);
  poll();
  expect((await result).at(-1)).toBe("session-expired");
});

it("coalesces refreshes during a download, saves an empty index and stops after denial", async () => {
  const pending = Promise.withResolvers<Response>();
  const request = vi
    .fn<(url: string) => Promise<Response>>()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(page(0))
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  vi.stubGlobal("fetch", request);
  const result = Effect.runPromise(Stream.runCollect(itemReplica("owner")));
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  for (let i = 0; i < 5; i++) refreshItems("owner");
  pending.resolve(page(0));
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  const empty = { version: 0, items: [], relations: [] };
  expect(await itemCache.read("owner")).toEqual(empty);
  refreshItems("pilot");
  await itemCache.read("pilot");
  expect(request).toHaveBeenCalledTimes(2);
  refreshItems("owner");
  expect(await result).toEqual([empty, "session-expired"]);
});

it("recovers from a cold failure on the next visible poll even without browser storage", async () => {
  vi.stubGlobal("indexedDB", undefined);
  const tab = { visibilityState: "hidden" };
  vi.stubGlobal("document", tab);
  const request = vi
    .fn<() => Promise<Response>>()
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce(
      page(4, [{ kind: "item", id: file.id, value: file }]),
    );
  vi.stubGlobal("fetch", request);
  const result = download(2);
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  poll();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(request).toHaveBeenCalledTimes(1);
  tab.visibilityState = "visible";
  poll();
  expect(await result).toEqual([
    "unavailable",
    { version: 4, items: [file], relations: [] },
  ]);
});

it("aborts an in-flight change request when the replica stops", async () => {
  const controller = new AbortController();
  const { signal } = controller;
  await itemCache.write("owner", index, signal);
  const started = Promise.withResolvers<AbortSignal>();
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
    started.resolve(init.signal!);
    return new Promise<Response>((_, reject) =>
      init.signal!.addEventListener("abort", () => reject(init.signal!.reason)),
    );
  });
  const done = Effect.runPromise(Stream.runDrain(itemReplica("owner")), {
    signal,
  }).catch(() => {});
  const request = await started.promise;
  controller.abort();
  await done;
  expect(request.aborted).toBe(true);
  expect(window.clearInterval).toHaveBeenCalledOnce();
  expect(await itemCache.read("owner")).toEqual(index);
});

it("commits the account's link coverage and original save dates only with a complete item download", async () => {
  const link = {
    ...file,
    kind: "link" as const,
    title: "https://example.org",
    savedAt: 1,
    updatedAt: 100,
  };
  const first = {
    version: 1,
    items: [link],
    relations: [],
    linksComplete: true,
  };
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        version: 1,
        changes: [{ kind: "item", id: link.id, value: link }],
        more: false,
        linksComplete: true,
      }),
    )
    .mockResolvedValueOnce(
      page(2, [{ kind: "item", id: task.id, value: task }], true),
    )
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(
      Response.json({
        version: 3,
        changes: [{ kind: "item", id: task.id, value: task }],
        more: false,
        linksComplete: false,
      }),
    );
  vi.stubGlobal("fetch", request);
  expect(await download(1)).toEqual([first]);
  expect(await download(2)).toEqual([first, "unavailable"]);
  expect(await itemCache.read("owner")).toEqual(first);
  expect(await download(2)).toEqual([
    first,
    { ...first, version: 3, items: [link, task], linksComplete: false },
  ]);
});

const indexedFile = {
  ...file,
  file: {
    revision: crypto.randomUUID(),
    mediaType: "text/markdown",
    authored: true,
    createdAt: 1,
    previewType: null,
    size: 12,
  },
};

it("replays the pre-file cache from zero and commits metadata and Files version only after the final page", async () => {
  const store = browserCacheStore("orumai-item-index");
  await store("readwrite", (db) =>
    requestResult(db.put({ ...index, cacheVersion: 3 }, "owner")),
  );
  const first = {
    version: 11,
    filesVersion: 3,
    items: [indexedFile],
    relations: [],
  };
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        version: 11,
        more: false,
        filesVersion: 3,
        changes: [{ kind: "item", id: file.id, value: indexedFile }],
      }),
    )
    .mockResolvedValueOnce(
      page(12, [{ kind: "item", id: file.id, value: null }], true),
    )
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(
      Response.json({
        version: 14,
        more: false,
        filesVersion: null,
        changes: [{ kind: "item", id: file.id, value: file }],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        version: 16,
        more: false,
        filesVersion: 6,
        changes: [{ kind: "item", id: file.id, value: indexedFile }],
      }),
    );
  vi.stubGlobal("fetch", request);
  expect(await download(1)).toEqual([first]);
  expect(await download(2)).toEqual([first, "unavailable"]);
  expect(await itemCache.read("owner")).toEqual(first);
  const partial = { ...first, version: 14, filesVersion: null, items: [file] };
  expect(await download(2)).toEqual([first, partial]);
  expect(await download(2)).toEqual([
    partial,
    { ...first, version: 16, filesVersion: 6 },
  ]);
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    path(0),
    path(11),
    path(12),
    path(11),
    path(14),
  ]);
});

it("backfills after a rolling upgrade even if no file has changed", async () => {
  const old = { version: 2, items: [file], relations: [] };
  await itemCache.write("owner", old, new AbortController().signal);
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ version: 2, filesVersion: 1, more: false, changes: [] }),
    )
    .mockResolvedValueOnce(
      Response.json({
        version: 2,
        filesVersion: 1,
        more: false,
        changes: [{ kind: "item", id: file.id, value: indexedFile }],
      }),
    );
  vi.stubGlobal("fetch", request);
  const current = { ...old, filesVersion: 1, items: [indexedFile] };
  expect(await download(2)).toEqual([old, current]);
  expect(request.mock.calls.map(([url]) => url)).toEqual([path(2), path(0)]);
  expect(await itemCache.read("owner")).toEqual(current);
});

it("advances the file counter on an idle item cursor only for a previously verified list", async () => {
  const before = {
    version: 3,
    filesVersion: 2,
    items: [indexedFile],
    relations: [],
  };
  await itemCache.write("owner", before, new AbortController().signal);
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValueOnce(
      Response.json({
        version: 3,
        filesVersion: 4,
        more: false,
        changes: [],
      }),
    ),
  );
  const after = { ...before, filesVersion: 4 };
  expect(await download(2)).toEqual([before, after]);
  expect(await itemCache.read("owner")).toEqual(after);
});

const taskWithDetails = {
  ...task,
  tagIds: [],
  task: {
    revision: crypto.randomUUID(),
    createdAt: 1,
    description: "Saved description",
    priority: null,
    status: "in-review" as const,
    assignee: "owner" as const,
    author: null,
    projectId: null,
    dueOn: null,
    latestRun: null,
  },
};

it("replays a pre-Tasks cache and commits the Tasks version only after all pages succeed", async () => {
  const store = browserCacheStore("orumai-item-index");
  await store("readwrite", (db) =>
    requestResult(
      db.put({ ...index, cacheVersion: 4, filesVersion: 1 }, "owner"),
    ),
  );
  const first = {
    version: 11,
    items: [taskWithDetails],
    tasksVersion: 4,
    filesVersion: 1,
    relations: [],
  };
  const second = { ...first, version: 14, tasksVersion: 5, items: [] };
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        version: 11,
        tasksVersion: 4,
        filesVersion: 1,
        more: false,
        changes: [{ kind: "item", id: task.id, value: taskWithDetails }],
      }),
    )
    .mockResolvedValueOnce(
      page(12, [{ kind: "item", id: task.id, value: null }], true),
    )
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(
      Response.json({
        version: 14,
        tasksVersion: 5,
        filesVersion: 1,
        more: false,
        changes: [{ kind: "item", id: task.id, value: null }],
      }),
    );
  vi.stubGlobal("fetch", request);
  expect(await download(1)).toEqual([first]);
  expect(await download(2)).toEqual([first, "unavailable"]);
  expect(await itemCache.read("owner")).toEqual(first);
  expect(await download(2)).toEqual([first, second]);
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    path(0),
    path(11),
    path(12),
    path(11),
  ]);
});

it("discards a download that switches formats between pages, then retries from the confirmed cursor", async () => {
  const first = {
    version: 3,
    projectsComplete: true,
    items: [],
    relations: [],
    tasksVersion: 0,
    filesVersion: 0,
  };
  await itemCache.write("owner", first, new AbortController().signal);
  const current = (changes: ItemChange[]) =>
    Response.json(
      {
        version: 5,
        more: false,
        projectsComplete: true,
        filesVersion: 1,
        tasksVersion: 1,
        changes,
      },
      { headers: { [itemsFormatHeader]: itemsFormat } },
    );
  const updateFile = { kind: "item" as const, id: file.id, value: indexedFile };
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      page(4, [{ kind: "item", id: task.id, value: task }], true),
    )
    .mockResolvedValueOnce(current([updateFile]))
    .mockResolvedValueOnce(
      current([
        { kind: "item", id: task.id, value: taskWithDetails },
        updateFile,
      ]),
    );
  vi.stubGlobal("fetch", request);
  expect(await download(2)).toEqual([first, "unavailable"]);
  expect(await itemCache.read("owner")).toEqual(first);
  const next = {
    version: 5,
    projectsComplete: true,
    items: [taskWithDetails, indexedFile],
    relations: [],
    tasksVersion: 1,
    filesVersion: 1,
  };
  expect(await download(2)).toEqual([first, next]);
  expect(await itemCache.read("owner")).toEqual(next);
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    path(3),
    path(4),
    path(3),
  ]);
});

it("recognizes an upgraded worker on an idle account with no collection counters", async () => {
  const first = { version: 3, items: [], relations: [] };
  await itemCache.write("owner", first, new AbortController().signal);
  const headers = { [itemsFormatHeader]: itemsFormat };
  const idle = { version: 3, more: false, changes: [] };
  const counters = { tasksVersion: 0, filesVersion: 0, projectsComplete: true };
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json(idle, { headers }))
    .mockResolvedValueOnce(
      Response.json(
        {
          ...idle,
          ...counters,
          changes: [{ kind: "item", id: task.id, value: null }],
        },
        { headers },
      ),
    );
  vi.stubGlobal("fetch", request);
  expect(await download(2)).toEqual([first, { ...first, ...counters }]);
  expect(request.mock.calls.map(([url]) => url)).toEqual([path(3), path(0)]);
});

it("backfills Tasks from a worker upgrade without losing Files at the same cursor", async () => {
  const old = {
    version: 2,
    items: [indexedFile, { ...task, tagIds: [] }],
    filesVersion: 3,
    relations: [],
  };
  await itemCache.write("owner", old, new AbortController().signal);
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        version: 2,
        filesVersion: 3,
        tasksVersion: 2,
        more: false,
        changes: [],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        version: 2,
        filesVersion: 3,
        tasksVersion: 2,
        more: false,
        changes: [indexedFile, taskWithDetails].map((value) => ({
          kind: "item",
          id: value.id,
          value,
        })),
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ version: 2, tasksVersion: 3, more: false, changes: [] }),
    );
  vi.stubGlobal("fetch", request);
  const current = {
    ...old,
    tasksVersion: 2,
    items: [indexedFile, taskWithDetails],
  };
  expect(await download(2)).toEqual([old, current]);
  expect(await itemCache.read("owner")).toEqual(current);
  expect(await download(2)).toEqual([current, { ...current, tasksVersion: 3 }]);
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    path(2),
    path(0),
    path(2),
  ]);
});

it("keeps a Tasks coverage gap on idle polls and only recovers on a changed snapshot", async () => {
  const gap = {
    version: 3,
    items: [taskWithDetails],
    tasksVersion: null,
    relations: [],
  };
  await itemCache.write("owner", gap, new AbortController().signal);
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          version: 3,
          tasksVersion: 5,
          linksComplete: false,
          more: false,
          changes: [],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          version: 4,
          tasksVersion: 6,
          more: false,
          changes: [{ kind: "item", id: task.id, value: taskWithDetails }],
        }),
      ),
  );
  const idle = { ...gap, linksComplete: false };
  expect(await download(2)).toEqual([gap, idle]);
  expect(await download(2)).toEqual([
    idle,
    { ...gap, version: 4, tasksVersion: 6 },
  ]);
});

it("restores the previous cache offline and replays project details once the worker upgrades", async () => {
  const summary = { ...task, kind: "project" as const, tagIds: [] };
  const project = {
    ...summary,
    project: {
      createdAt: 1,
      repositoryUrl: "https://example.com/work/launch",
      baseBranch: "main",
      description: "Launch",
    },
  };
  const before = {
    version: 12,
    items: [summary, indexedFile],
    relations: [],
    tasksVersion: 3,
    filesVersion: 2,
  };
  await itemCache.write("owner", before, new AbortController().signal);
  const headers = { [itemsFormatHeader]: itemsFormat };
  const idle = { version: 12, more: false, changes: [] };
  const request = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(Response.json(idle, { headers }))
    .mockResolvedValueOnce(
      Response.json(
        {
          ...idle,
          projectsComplete: true,
          tasksVersion: 3,
          filesVersion: 2,
          changes: [project, indexedFile].map((value) => ({
            kind: "item",
            id: value.id,
            value,
          })),
        },
        { headers },
      ),
    )
    .mockResolvedValueOnce(
      Response.json({ ...idle, tasksVersion: 4 }, { headers }),
    );
  vi.stubGlobal("fetch", request);
  expect(await download(2)).toEqual([before, "unavailable"]);
  const after = {
    ...before,
    projectsComplete: true,
    items: [project, indexedFile],
  };
  expect(await download(2)).toEqual([before, after]);
  expect(await itemCache.read("owner")).toEqual(after);
  expect(await download(2)).toEqual([after, { ...after, tasksVersion: 4 }]);
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    path(12),
    path(12),
    path(0),
    path(12),
  ]);
});

it("holds a project coverage gap until a later cursor confirms a complete list", async () => {
  const before = {
    version: 3,
    items: [],
    relations: [],
    projectsComplete: true,
  };
  const gap = { ...before, projectsComplete: false };
  await itemCache.write("owner", before, new AbortController().signal);
  const idle = { version: 3, more: false, changes: [] };
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ ...idle, projectsComplete: false }))
    .mockResolvedValueOnce(
      Response.json({ ...idle, projectsComplete: true, linksComplete: false }),
    )
    .mockResolvedValueOnce(
      Response.json({
        ...idle,
        version: 4,
        projectsComplete: true,
        changes: [{ kind: "item", id: task.id, value: null }],
      }),
    );
  vi.stubGlobal("fetch", request);
  expect(await download(2)).toEqual([before, gap]);
  const second = { ...gap, linksComplete: false };
  expect(await download(2)).toEqual([gap, second]);
  expect(await download(2)).toEqual([second, { ...before, version: 4 }]);
});

it("keeps the numeric account cursor separate and replaces its prior-format cache only after replay", async () => {
  const prior = {
    ...index,
    projectsComplete: true,
    filesVersion: 1,
    tasksVersion: 1,
  };
  await browserCacheStore("orumai-item-index")("readwrite", (store) =>
    requestResult(store.put({ ...prior, cacheVersion: 5 }, "owner")),
  );
  const recover = tagItem(alpha);
  const reply = (
    format: string,
    version: number,
    items: ItemIndex["items"] = [],
    more = false,
  ) =>
    Response.json(
      {
        version,
        more,
        changes: items.map((value) => ({ kind: "item", id: value.id, value })),
        ...(!more
          ? { projectsComplete: true, filesVersion: 1, tasksVersion: 1 }
          : {}),
      },
      { headers: { [itemsFormatHeader]: format } },
    );
  let phase = "fail";
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    expect(headers.get(itemsFormatHeader)).toBe(itemsFormat);
    expect(headers.get(itemsAcceptFormatHeader)).toBe(
      itemFormatOffer(directoryItemsFormat),
    );
    if (phase === "rollback")
      return url === path(0)
        ? reply(itemsFormat, 9, [task, file])
        : reply(itemsFormat, 10);
    if (url === path(10)) return reply(catalogItemsFormat, 10);
    if (url === path(0)) return reply(catalogItemsFormat, 6, [recover], true);
    expect(url).toBe(path(6));
    return phase === "fail"
      ? new Response(null, { status: 503 })
      : reply(catalogItemsFormat, 10, [task, file]);
  });
  vi.stubGlobal("fetch", fetch);
  expect(await download(2)).toEqual([prior, "unavailable"]);
  expect(await itemCache.read("owner")).toEqual(prior);

  phase = "retry";
  const upgraded = {
    ...prior,
    format: itemFormatOffer(catalogItemsFormat),
    items: [recover, task, file],
    relations: [],
  };
  expect(await download(2)).toEqual([prior, upgraded]);
  expect(await itemCache.read("owner")).toEqual(upgraded);

  phase = "rollback";
  const rollback = { ...prior, version: 9, relations: [] };
  expect(await download(2)).toEqual([upgraded, rollback]);
  expect(await itemCache.read("owner")).toEqual(rollback);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(
    [10, 0, 6, 10, 0, 6, 10, 0].map(path),
  );
});

it("keeps unrelated items readable when an earlier page carries a malformed directory detail", async () => {
  const id = crypto.randomUUID();
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json(
        {
          version: 1,
          more: true,
          changes: [
            {
              kind: "item",
              id,
              value: {
                id,
                kind: "contact",
                title: "Private",
                tagIds: [],
                updatedAt: 0,
                contact: { kind: "person", addresses: [false] },
              },
            },
          ],
        },
        { headers: { [itemsFormatHeader]: directoryItemsFormat } },
      ),
    )
    .mockResolvedValueOnce(
      Response.json(
        {
          version: 2,
          more: false,
          contactsCount: 1,
          changes: [{ kind: "item", id: task.id, value: task }],
        },
        { headers: { [itemsFormatHeader]: directoryItemsFormat } },
      ),
    );
  vi.stubGlobal("fetch", fetch);
  expect(await download(1)).toMatchObject([
    { version: 2, contactsCount: null },
  ]);
  const confirmed = await itemCache.read("owner");
  expect(confirmed?.items).toContainEqual(task);
  expect(
    confirmed?.items.find((item) => item.id === id)?.contact,
  ).toBeUndefined();
  expect(contactsFromItems(confirmed)).toBeNull();
});
