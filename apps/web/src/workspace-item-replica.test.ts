import { expect, it, vi } from "@effect/vitest";
import { Effect, Stream } from "effect";
import { IDBFactory } from "fake-indexeddb";
import { markBrowserSessionChanged } from "./browser-session-change.ts";
import { contactsFromItems } from "./item-contacts.ts";
import {
  itemCache,
  readScopedItemCache,
  writeScopedItemCache,
} from "./item-cache.ts";
import { recheckItemAccess, refreshItems } from "./item-replica.ts";
import {
  itemCursor,
  itemFormatOffer,
  itemSourcesApi,
  itemsAccountHeader,
  itemsAcceptFormatHeader,
  itemsCursorHeader,
  itemsFormatHeader,
  itemsVersionHeader,
  parseItemCursor,
  workspaceDirectoryItemsFormat,
  workspaceItemsFormat,
  type IndexedItem,
  type ItemPage,
  type ItemSource,
  type WorkspaceItemSync,
} from "./item-sync-contract.ts";
import { requestResult } from "./replica-cache.ts";
import { replicaScope } from "./replica-scope.ts";
import { workspaceItemReplica } from "./workspace-item-replica.ts";
import { workspaceIdHeader } from "./workspaces-contract.ts";

const source = (): ItemSource => ({
  workspaceId: crypto.randomUUID(),
  accessRevision: "a".repeat(32),
  initial: false,
});

it("keeps a stalled replay independent and fences a replaced grant", async () => {
  const slow = source();
  const healthy = source();
  const rotated = { ...slow, accessRevision: "b".repeat(32) };
  const rejoined = { ...slow, accessRevision: "c".repeat(32) };
  const id = crypto.randomUUID();
  const revision = crypto.randomUUID();
  const item = (title: string, scope = slow): IndexedItem => ({
    kind: "view",
    id,
    title,
    updatedAt: 1,
    tagIds: [],
    view: {
      id,
      name: title,
      revision,
      createdAt: 1,
      updatedAt: 1,
      definition: {
        source: "search",
        query: {
          type: "all",
          workspaceIds: [scope.workspaceId],
          tagIds: [],
          query: "",
        },
        layout: "list",
        grouped: false,
        sort: "default",
        columns: ["title"],
      },
    },
  });
  const response = (
    scope: ItemSource,
    version: number,
    title?: string,
    more = false,
  ) => {
    const page: ItemPage = {
      version,
      more,
      changes: title ? [{ kind: "item", id, value: item(title, scope) }] : [],
      ...(more
        ? {}
        : {
            projectsComplete: true,
            linksComplete: true,
            filesVersion: version,
            tasksVersion: version,
          }),
    };
    return Response.json(page, {
      headers: {
        [itemsFormatHeader]: workspaceItemsFormat,
        [itemsVersionHeader]: String(version),
        [itemsCursorHeader]: itemCursor(scope, version),
        [workspaceIdHeader]: scope.workspaceId,
      },
    });
  };
  const stalled = Promise.withResolvers<Response>();
  const replacement = Promise.withResolvers<Response>();
  const late = Promise.withResolvers<Response>();
  const rechecked = Promise.withResolvers<void>();
  const calls: { id: string; version: number }[] = [];
  let discoveries = 0;
  let phase = "initial";
  const interval = vi.fn();
  const browser = Object.assign(new EventTarget(), {
    setInterval: interval,
    clearInterval: vi.fn(),
  });
  const connectivity = { onLine: true };
  vi.stubGlobal("window", browser);
  vi.stubGlobal("navigator", connectivity);
  vi.stubGlobal("document", { visibilityState: "visible" });
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("fetch", async (path: string) => {
    if (path === itemSourcesApi) {
      discoveries++;
      if (phase === "rotate") await rechecked.promise;
      return Response.json(
        phase === "rotate"
          ? [rotated, healthy]
          : phase === "rejoin"
            ? [rejoined, healthy]
            : phase === "missed"
              ? [healthy]
              : [slow, healthy],
        {
          headers: { [itemsFormatHeader]: workspaceItemsFormat },
        },
      );
    }
    const cursor = parseItemCursor(
      new URL(path, "https://fixture.invalid").searchParams.get("after")!,
    )!;
    calls.push({ id: cursor.workspaceId, version: cursor.version });
    if (cursor.workspaceId === healthy.workspaceId) {
      if (cursor.version === 0) return response(healthy, 3, "Healthy initial");
      if (cursor.version === 3 && phase !== "initial")
        return response(healthy, 4, "Healthy edit");
      return response(healthy, cursor.version);
    }
    if (cursor.accessRevision === rotated.accessRevision)
      return replacement.promise;
    if (cursor.accessRevision === rejoined.accessRevision)
      return cursor.version === 0
        ? response(rejoined, 4, "Rejoined")
        : response(rejoined, cursor.version);
    if (cursor.version === 9 && phase === "stale") return late.promise;
    if (cursor.version === 0) return response(slow, 8, "Slow draft", true);
    if (phase === "initial") return stalled.promise;
    if (cursor.version === 8) return response(slow, 9, "Slow confirmed");
    return response(slow, cursor.version);
  });
  const latest = new Map<string, WorkspaceItemSync>();
  const controller = new AbortController();
  const stream = Effect.runPromise(
    Stream.runForEach(workspaceItemReplica("owner"), (update) =>
      Effect.sync(() => {
        if (typeof update !== "string" && "status" in update)
          latest.set(update.source.workspaceId, update);
      }),
    ),
    { signal: controller.signal },
  ).catch((error) => {
    if (!controller.signal.aborted) throw error;
  });
  try {
    await vi.waitFor(() => {
      expect(latest.get(healthy.workspaceId)?.snapshot?.items).toEqual([
        item("Healthy initial", healthy),
      ]);
      expect(latest.get(slow.workspaceId)).toMatchObject({
        status: "syncing",
        progress: 8,
        snapshot: null,
      });
      expect(calls).toContainEqual({ id: slow.workspaceId, version: 8 });
    });
    expect(interval).toHaveBeenCalledTimes(1);
    stalled.resolve(new Response(null, { status: 503 }));
    await vi.waitFor(() =>
      expect(latest.get(slow.workspaceId)).toMatchObject({
        status: "unavailable",
        progress: 8,
        snapshot: null,
      }),
    );
    phase = "retry";
    for (let n = 0; n < 10; n++) refreshItems("owner");
    await vi.waitFor(() => {
      expect(latest.get(slow.workspaceId)?.snapshot?.items).toEqual([
        item("Slow confirmed"),
      ]);
      expect(latest.get(healthy.workspaceId)?.snapshot?.items).toEqual([
        item("Healthy edit", healthy),
      ]);
    });
    expect(discoveries).toBe(2);
    expect(
      calls
        .filter((call) => call.id === slow.workspaceId)
        .map((call) => call.version),
    ).toEqual([0, 8, 8]);

    phase = "stale";
    refreshItems("owner");
    await vi.waitFor(() =>
      expect(calls).toContainEqual({ id: slow.workspaceId, version: 9 }),
    );
    phase = "rotate";
    recheckItemAccess("owner", slow.workspaceId);
    await vi.waitFor(() => {
      expect(latest.get(slow.workspaceId)).toMatchObject({
        status: "checking-access",
        snapshot: null,
      });
      const unchanged = latest.get(healthy.workspaceId);
      expect(unchanged?.snapshot?.items).toEqual([
        item("Healthy edit", healthy),
      ]);
    });
    rechecked.resolve();
    await vi.waitFor(() => {
      expect(latest.get(slow.workspaceId)).toMatchObject({
        source: rotated,
        status: "syncing",
        progress: 0,
        snapshot: null,
      });
      expect(
        calls.filter((call) => call.id === slow.workspaceId).at(-1)?.version,
      ).toBe(0);
    });
    replacement.resolve(new Response(null, { status: 404 }));
    await vi.waitFor(() => {
      expect(latest.get(slow.workspaceId)).toMatchObject({
        status: "access-lost",
        snapshot: null,
      });
      expect(latest.get(healthy.workspaceId)?.snapshot?.items).toEqual([
        item("Healthy edit", healthy),
      ]);
    });

    phase = "rejoin";
    refreshItems("owner");
    await vi.waitFor(() =>
      expect(latest.get(slow.workspaceId)).toMatchObject({
        source: rejoined,
        status: "ready",
        progress: 4,
        snapshot: { items: [item("Rejoined")] },
      }),
    );
    late.resolve(response(slow, 10, "Late response from removed grant"));
    expect(await readScopedItemCache("owner", slow)).toBeNull();
    expect((await readScopedItemCache("owner", rejoined))?.items).toEqual([
      item("Rejoined"),
    ]);
    expect(latest.get(healthy.workspaceId)?.progress).toBe(4);
    connectivity.onLine = false;
    browser.dispatchEvent(new Event("offline"));
    await vi.waitFor(() =>
      expect(latest.get(slow.workspaceId)).toMatchObject({
        status: "checking-access",
        snapshot: null,
      }),
    );
    phase = "missed";
    connectivity.onLine = true;
    browser.dispatchEvent(new Event("online"));
    await vi.waitFor(() => {
      expect(latest.get(slow.workspaceId)?.status).toBe("access-lost");
      expect(latest.get(healthy.workspaceId)?.status).toBe("ready");
    });
    expect(await readScopedItemCache("owner", rejoined)).toBeNull();
  } finally {
    controller.abort();
    await stream;
    vi.unstubAllGlobals();
  }
});

it("restores only private cache while discovery is offline, then restores matching shared cursors", async () => {
  const personal = { ...source(), initial: true };
  const shared = source();
  const discovery = Promise.withResolvers<Response>();
  const page = Promise.withResolvers<Response>();
  const calls: string[] = [];
  vi.stubGlobal("window", { setInterval: vi.fn(), clearInterval: vi.fn() });
  vi.stubGlobal("document", { visibilityState: "visible" });
  vi.stubGlobal("indexedDB", new IDBFactory());
  let offline = true;
  vi.stubGlobal("fetch", async (path: string) => {
    calls.push(path);
    if (path === itemSourcesApi) {
      if (offline) throw new Error("offline");
      return discovery.promise;
    }
    return page.promise;
  });
  const controller = new AbortController();
  for (const scope of [personal, shared])
    await writeScopedItemCache(
      "owner",
      scope,
      { source: scope, version: 7, items: [], relations: [] },
      controller.signal,
      () => true,
      false,
    );
  const updates: unknown[] = [];
  const running = Effect.runPromise(
    Stream.runForEach(workspaceItemReplica("owner"), (update) =>
      Effect.sync(() => {
        updates.push(update);
      }),
    ),
    { signal: controller.signal },
  ).catch((error) => {
    if (!controller.signal.aborted) throw error;
  });
  try {
    await vi.waitFor(() => expect(updates).toContain("unavailable"));
    expect(updates).toContainEqual({
      source: personal,
      version: 7,
      items: [],
      relations: [],
    });
    expect(updates).not.toContainEqual(
      expect.objectContaining({ source: shared }),
    );
    offline = false;
    refreshItems("owner");
    discovery.resolve(
      Response.json([personal, shared], {
        headers: { [itemsFormatHeader]: workspaceItemsFormat },
      }),
    );
    await vi.waitFor(() => {
      expect(updates).toContainEqual(
        expect.objectContaining({
          source: shared,
          progress: 7,
          snapshot: { source: shared, items: [], relations: [], version: 7 },
        }),
      );
      expect(calls).toContain(
        `/api/items/changes?after=${itemCursor(shared, 7)}`,
      );
      expect(calls).toContain(
        `/api/items/changes?after=${itemCursor(personal, 7)}`,
      );
    });
  } finally {
    controller.abort();
    page.resolve(new Response(null, { status: 503 }));
    await running;
    vi.unstubAllGlobals();
  }
});

it("replays format upgrades and rollbacks atomically inside the confirmed workspace grant", async () => {
  const scope = { ...source(), initial: true };
  const rotated = { ...scope, accessRevision: "b".repeat(32) };
  const item: IndexedItem = {
    id: crypto.randomUUID(),
    kind: "tag",
    title: "Confirmed",
    tagIds: [],
    updatedAt: 1,
  };
  const recovered: IndexedItem = {
    ...item,
    id: crypto.randomUUID(),
    title: "Recovered on replay",
    kind: "contact",
    contact: {
      kind: "person",
      revision: crypto.randomUUID(),
      name: "Recovered on replay",
      addresses: ["private@example.com"],
      domains: [],
      hasPhoto: true,
      avatarStyle: null,
    },
  };
  const prior = {
    source: scope,
    version: 12,
    items: [item],
    relations: [],
    projectsComplete: true,
    filesVersion: 1,
    tasksVersion: 1,
  };
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), {
      setInterval: vi.fn(),
      clearInterval: vi.fn(),
    }),
  );
  vi.stubGlobal("document", { visibilityState: "visible" });
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key),
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  await itemCache.withStore("readwrite", async (store) => {
    for (const account of ["owner", "other"]) {
      await requestResult(
        store.put({ ...prior, cacheVersion: 5 }, replicaScope(account, scope)),
      );
    }
  });

  const calls: number[] = [];
  const late = Promise.withResolvers<Response>();
  let phase = "fail";
  const page = (
    source: ItemSource,
    format: string,
    version: number,
    items: IndexedItem[] = [],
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
        ...(!more && format === workspaceDirectoryItemsFormat
          ? { contactsCount: 1 }
          : {}),
      },
      {
        headers: {
          [itemsFormatHeader]: format,
          [itemsVersionHeader]: String(version),
          [itemsCursorHeader]: itemCursor(source, version),
          [workspaceIdHeader]: source.workspaceId,
        },
      },
    );
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    expect(headers.get(itemsAccountHeader)).toBe("owner");
    if (path === itemSourcesApi) {
      return Response.json([phase === "rotate" ? rotated : scope], {
        headers: { [itemsFormatHeader]: workspaceItemsFormat },
      });
    }
    expect(headers.get(itemsFormatHeader)).toBe(workspaceItemsFormat);
    expect(headers.get(itemsAcceptFormatHeader)).toBe(
      itemFormatOffer(workspaceDirectoryItemsFormat),
    );
    const cursor = parseItemCursor(
      new URL(path, "https://fixture.invalid").searchParams.get("after")!,
    )!;
    calls.push(cursor.version);
    if (phase === "rotate") {
      expect(cursor.accessRevision).toBe(rotated.accessRevision);
      expect(cursor.version).toBe(0);
      return late.promise;
    }
    if (phase === "rollback")
      return cursor.version === 0
        ? page(scope, workspaceItemsFormat, 9, [item])
        : new Response(null, { status: 409 });
    if (cursor.version === 12)
      return page(scope, workspaceDirectoryItemsFormat, 12);
    if (cursor.version === 9)
      return page(scope, workspaceDirectoryItemsFormat, 9);
    if (cursor.version === 0)
      return page(scope, workspaceDirectoryItemsFormat, 6, [recovered], true);
    expect(cursor.version).toBe(6);
    return phase === "fail"
      ? new Response(null, { status: 503 })
      : page(scope, workspaceDirectoryItemsFormat, 12, [item]);
  });

  let latest: WorkspaceItemSync | undefined;
  const controller = new AbortController();
  const stream = Effect.runPromise(
    Stream.runForEach(workspaceItemReplica("owner"), (update) =>
      Effect.sync(() => {
        if (typeof update !== "string" && "status" in update) latest = update;
      }),
    ),
    { signal: controller.signal },
  ).catch((error) => {
    if (!controller.signal.aborted) throw error;
  });
  try {
    await vi.waitFor(() =>
      expect(latest).toMatchObject({
        status: "unavailable",
        progress: 6,
        snapshot: prior,
      }),
    );
    expect(calls).toEqual([12, 0, 6]);
    expect(await readScopedItemCache("owner", scope)).toEqual(prior);
    expect(contactsFromItems(latest?.snapshot ?? null)).toBeNull();

    phase = "retry";
    refreshItems("owner");
    await vi.waitFor(() =>
      expect(latest).toMatchObject({
        status: "ready",
        snapshot: {
          format: itemFormatOffer(workspaceDirectoryItemsFormat),
          version: 12,
          items: [recovered, item],
        },
      }),
    );
    expect(calls).toEqual([12, 0, 6, 6]);
    expect(await readScopedItemCache("owner", scope)).toEqual(latest?.snapshot);
    expect(
      contactsFromItems(await readScopedItemCache("owner", scope)),
    ).toMatchObject([
      {
        addresses: ["private@example.com"],
        photo: recovered.contact?.revision,
      },
    ]);
    expect(
      contactsFromItems(await readScopedItemCache("other", scope)),
    ).toBeNull();

    phase = "rollback";
    refreshItems("owner");
    await vi.waitFor(() =>
      expect(latest).toMatchObject({
        status: "ready",
        snapshot: { version: 9, items: [item] },
      }),
    );
    expect(latest?.snapshot?.format).toBeUndefined();
    expect(calls.slice(4)).toEqual([12, 0]);
    expect(await readScopedItemCache("owner", scope)).toEqual(latest?.snapshot);

    phase = "retry";
    refreshItems("owner");
    await vi.waitFor(async () => {
      expect(
        contactsFromItems(await readScopedItemCache("owner", scope)),
      ).toHaveLength(1);
    });
    expect(calls.slice(6)).toEqual([9, 0, 6]);

    phase = "rotate";
    recheckItemAccess("owner", scope.workspaceId);
    await vi.waitFor(() => {
      expect(latest).toMatchObject({
        source: rotated,
        status: "syncing",
        snapshot: null,
      });
      expect(calls.slice(9)).toEqual([0]);
    });
    markBrowserSessionChanged();
    late.resolve(page(rotated, workspaceDirectoryItemsFormat, 13, [recovered]));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(latest?.snapshot).toBeNull();
    expect(await readScopedItemCache("owner", rotated)).toBeNull();
    expect(await readScopedItemCache("owner", scope)).toBeNull();
    expect(await readScopedItemCache("other", scope)).toEqual(prior);
  } finally {
    controller.abort();
    await stream;
    vi.unstubAllGlobals();
  }
});
