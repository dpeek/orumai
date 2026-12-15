import { expect, it, vi } from "@effect/vitest";
import { Effect, Stream } from "effect";
import { IDBFactory } from "fake-indexeddb";
import { readScopedItemCache, writeScopedItemCache } from "./item-cache.ts";
import { recheckItemAccess, refreshItems } from "./item-replica.ts";
import {
  itemCursor,
  itemSourcesApi,
  itemsCursorHeader,
  itemsFormatHeader,
  itemsVersionHeader,
  parseItemCursor,
  workspaceItemsFormat,
  type IndexedItem,
  type ItemPage,
  type ItemSource,
  type WorkspaceItemSync,
} from "./item-sync-contract.ts";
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
  const item = (title: string): IndexedItem => ({
    kind: "tag",
    id,
    title,
    updatedAt: 1,
    tagIds: [],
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
      changes: title ? [{ kind: "item", id, value: item(title) }] : [],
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
        item("Healthy initial"),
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
        item("Healthy edit"),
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
      expect(unchanged?.snapshot?.items).toEqual([item("Healthy edit")]);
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
        item("Healthy edit"),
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
