import { expect, it, vi } from "@effect/vitest";
import { Effect, Stream } from "effect";
import { IDBFactory } from "fake-indexeddb";
import { refreshItems } from "./item-replica.ts";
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

it("keeps a stalled replay independent and retains confirmed data through grant renewal", async () => {
  const slow = source();
  const healthy = source();
  const rotated = { ...slow, accessRevision: "b".repeat(32) };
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
  const calls: { id: string; version: number }[] = [];
  let discoveries = 0;
  let phase = "initial";
  const interval = vi.fn();
  vi.stubGlobal("window", { setInterval: interval, clearInterval: vi.fn() });
  vi.stubGlobal("document", { visibilityState: "visible" });
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("fetch", async (path: string) => {
    if (path === itemSourcesApi) {
      discoveries++;
      return Response.json(
        phase === "rotate" ? [rotated, healthy] : [slow, healthy],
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

    phase = "rotate";
    refreshItems("owner");
    await vi.waitFor(() => {
      expect(latest.get(slow.workspaceId)).toMatchObject({
        source: rotated,
        status: "syncing",
        progress: 0,
        snapshot: { version: 9, items: [item("Slow confirmed")] },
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
  } finally {
    controller.abort();
    await stream;
    vi.unstubAllGlobals();
  }
});
