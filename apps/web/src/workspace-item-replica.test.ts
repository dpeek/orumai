import { expect, it } from "@effect/vitest";
import { vi } from "vitest";
import { Effect, Stream } from "effect";
import { IDBFactory } from "fake-indexeddb";
import { markBrowserSessionChanged } from "./browser-session-change.ts";
import { contactDirectorySource, contactsFromItems } from "./item-contacts.ts";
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
import {
  itemSourcesChanged,
  scopedItemChangesParameter,
} from "./workspace-change-contract.ts";
import { changes } from "./workspace-changes.ts";
import * as Soup from "./soup.ts";
import * as Tasks from "./tasks.ts";
import * as Editor from "./workspace-editor.ts";
import * as Edits from "./task-edits.ts";
import { taskListFilters } from "./tasks-filters.ts";
import { embeddedDetailFor } from "./item-selection.ts";
import { tasksFromItems } from "./item-tasks.ts";
import { taskListRows, taskListWorkspaces } from "./task-list-workspaces.ts";
import { workspaceQuery } from "./workspace-search-sources.ts";
import { workspaceItemReplica } from "./workspace-item-replica.ts";
import { workspaceIdHeader } from "./workspaces-contract.ts";

vi.mock(
  import.meta.resolve("@stylexjs/stylex", import.meta.resolve("@orumai/ui")),
  () => ({
    create: (styles: unknown) => styles,
    defineVars: (tokens: unknown) => tokens,
    createTheme: () => ({}),
    defineMarker: () => ({}),
    defaultMarker: () => ({}),
    keyframes: () => "pulse",
    props: () => ({ className: "test" }),
    when: { ancestor: (selector: string) => selector },
  }),
);

const source = (): ItemSource => ({
  workspaceId: crypto.randomUUID(),
  accessRevision: "a".repeat(32),
  initial: false,
});

it("requests only the notified workspace and catches up after replay and reconnect", async () => {
  const a = source();
  const b = { ...source(), initial: true };
  const sockets: Socket[] = [];
  class Socket {
    onopen!: () => void;
    onclose!: (event: { code: number }) => void;
    onmessage!: (event: { data: string }) => void;
    constructor(readonly url: URL) {
      sockets.push(this);
    }
    close() {}
    deliver(data: string) {
      this.onmessage({ data });
    }
  }
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), {
      location: new URL("https://fixture.invalid/app/tasks"),
      setInterval: vi.fn(),
      clearInterval: vi.fn(),
      setTimeout,
      clearTimeout,
    }),
  );
  vi.stubGlobal("document", new EventTarget());
  vi.stubGlobal("indexedDB", new IDBFactory());
  const id = crypto.randomUUID();
  const item = (title: string): IndexedItem => ({
    id,
    kind: "link",
    title,
    updatedAt: 1,
    tagIds: [],
  });
  const calls: string[] = [];
  const replay = Promise.withResolvers<void>();
  let aVersion = 1;
  let bVersion = 1;
  let continuation = false;
  vi.stubGlobal("fetch", async (path: string) => {
    if (path === itemSourcesApi) {
      calls.push("inventory");
      return Response.json([b, a], {
        headers: { [itemsFormatHeader]: workspaceItemsFormat },
      });
    }
    const after = new URL(path, "https://fixture.invalid").searchParams.get(
      "after",
    );
    if (!after) return new Response(null, { status: 503 });
    const cursor = parseItemCursor(after)!;
    const isA = cursor.workspaceId === a.workspaceId;
    calls.push(`${isA ? "A" : "B"}:${cursor.version}`);
    const paginated = isA && cursor.version === 2 && aVersion === 3;
    let version = isA ? aVersion : bVersion;
    if (paginated) {
      await replay.promise;
      continuation = true;
    } else if (isA && continuation) {
      continuation = false;
      version = cursor.version;
    }
    const page: ItemPage = {
      version,
      more: paginated,
      changes:
        version === cursor.version
          ? []
          : [
              {
                kind: "item",
                id,
                value:
                  isA && version === 4
                    ? null
                    : item(`${isA ? "A" : "B"} ${version}`),
              },
            ],
      projectsComplete: true,
      linksComplete: true,
      filesVersion: version,
      tasksVersion: version,
    };
    return Response.json(page, {
      headers: {
        [itemsFormatHeader]: workspaceItemsFormat,
        [itemsVersionHeader]: String(version),
        [itemsCursorHeader]: itemCursor(cursor, version),
        [workspaceIdHeader]: cursor.workspaceId,
      },
    });
  });
  const controller = new AbortController();
  const latest = new Map<string, WorkspaceItemSync>();
  const ready = (source: ItemSource, version: number, items?: IndexedItem[]) =>
    vi.waitFor(() =>
      expect(latest.get(source.workspaceId)).toMatchObject({
        status: "ready",
        progress: version,
        ...(items && { snapshot: { items } }),
      }),
    );
  const stream = Effect.runPromise(
    Effect.all(
      [
        Stream.runDrain(changes("owner", false)),
        Stream.runForEach(workspaceItemReplica("owner"), (update) =>
          Effect.sync(() => {
            if (typeof update !== "string" && "status" in update)
              latest.set(update.source.workspaceId, update);
          }),
        ),
      ],
      { concurrency: "unbounded" },
    ),
    { signal: controller.signal },
  ).catch((error) => {
    if (!controller.signal.aborted) throw error;
  });
  const event = JSON.stringify({ type: "items.workspace-changed", ...a });
  try {
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const socket = sockets[0]!;
    expect(socket.url.searchParams.get(scopedItemChangesParameter)).toBe("1");
    socket.onopen();
    await Promise.all([ready(a, 1), ready(b, 1)]);
    calls.length = 0;

    aVersion = 2;
    refreshItems("owner", a); // The writer's response and a burst of socket events.
    for (let i = 0; i < 10; i++) socket.deliver(event);
    await ready(a, 2, [item("A 2")]);
    expect(calls).toEqual(["A:1"]);
    calls.length = 0;

    aVersion = 3;
    socket.deliver(event);
    await vi.waitFor(() => expect(calls).toEqual(["A:2"]));
    aVersion = 4;
    for (let i = 0; i < 10; i++) socket.deliver(event);
    // Let the coalescing window elapse while the first page is still in flight.
    await new Promise((resolve) => setTimeout(resolve, 50));
    replay.resolve();
    await ready(a, 4, []);
    expect(calls).toEqual(["A:2", "A:3", "A:3"]);
    calls.length = 0;

    // An older Worker sends an inventory wakeup even on an opted-in connection.
    bVersion = 2;
    socket.deliver(itemSourcesChanged);
    await ready(b, 2);
    expect(calls).toEqual(["inventory", "B:1", "A:4"]);
    calls.length = 0;

    socket.onclose({ code: 1006 });
    await vi.waitFor(() => expect(sockets).toHaveLength(2), { timeout: 2_000 });
    calls.length = 0;
    bVersion = 3;
    sockets[1]!.onopen();
    await ready(b, 3);
    expect(calls).toEqual(["inventory", "B:2", "A:4"]);

    // An unrecognized grant revision is only a prompt to rediscover.
    calls.length = 0;
    aVersion = 5;
    sockets[1]!.deliver(
      JSON.stringify({
        type: "items.workspace-changed",
        ...a,
        accessRevision: "b".repeat(32),
      }),
    );
    await ready(a, 5, [item("A 5")]);
    expect(calls).toEqual(["inventory", "B:3", "A:4"]);
  } finally {
    replay.resolve();
    controller.abort();
    await stream;
    vi.unstubAllGlobals();
  }
});

it("keeps a stalled replay independent and fences a replaced grant", async () => {
  const slow = { ...source(), writable: true };
  const healthy = { ...source(), initial: true, writable: true };
  const rotated = { ...slow, accessRevision: "b".repeat(32) };
  const rejoined = { ...slow, accessRevision: "c".repeat(32) };
  const id = crypto.randomUUID();
  const revision = crypto.randomUUID();
  const item = (title: string): IndexedItem => ({
    kind: "task",
    id,
    title,
    updatedAt: 1,
    tagIds: [],
    task: {
      revision,
      description: "",
      status: "not-started",
      author: "owner",
      assignee: null,
      createdAt: 1,
      priority: null,
      dueOn: null,
      latestRun: null,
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
    if (cursor.version === 10 && phase === "stale") return late.promise;
    if (cursor.version === 9 && phase === "advance")
      return response(slow, 10, "New feed revision");
    if (cursor.version === 0) return response(slow, 8, "Slow draft", true);
    if (phase === "initial") return stalled.promise;
    if (cursor.version === 8) return response(slow, 9, "Slow confirmed");
    return response(slow, cursor.version);
  });
  const latest = new Map<string, WorkspaceItemSync>();
  let soup = Soup.initial;
  const selected = () =>
    embeddedDetailFor({
      soup,
      embeddedDetail: null,
      scopedItem: { workspaceId: slow.workspaceId, id },
      searchSelection: null,
      workspaceItem: null,
    });
  const query = () =>
    workspaceQuery(
      [],
      soup,
      { type: "tasks", workspaceIds: [], tagIds: [], query: "" },
      false,
    );
  const titles = (editor?: Editor.Model) => {
    const tasks = {
      ...Tasks.initial,
      list: "all" as const,
      filters: taskListFilters.all,
      index: tasksFromItems(Soup.snapshot(soup)),
    };
    const scope = taskListWorkspaces(
      tasks,
      soup,
      null,
      editor ? { [slow.workspaceId]: editor } : {},
    );
    return taskListRows(tasks, scope.workspaces)
      .map(({ task }) => task.title)
      .sort();
  };
  const controller = new AbortController();
  const stream = Effect.runPromise(
    Stream.runForEach(workspaceItemReplica("owner"), (update) =>
      Effect.sync(() => {
        if (update !== "session-expired") soup = Soup.receive(soup, update);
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
    expect(titles()).toEqual(["Healthy initial"]);
    expect(query().fallbacks.map(({ workspaceId }) => workspaceId)).toEqual([
      slow.workspaceId,
    ]);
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

    expect(titles()).toEqual(["Healthy edit", "Slow confirmed"]);
    expect(selected()).toMatchObject({ id, kind: "task", source: slow });
    expect(query().fallbacks).toEqual([]);
    expect(
      query().local.flatMap(({ rows }) => rows.map((row) => row.id)),
    ).toEqual([id, id]);

    const editor = Editor.receive(
      Editor.init({ id: crypto.randomUUID(), accountId: "owner" }, slow),
      Soup.snapshot(soup, slow)!,
    ).model;
    const task = editor.tasks.index!.tasks[0]!;
    const pending = {
      ...editor,
      tasks: {
        ...editor.tasks,
        edits: {
          [id]: Edits.stage(task, Edits.init(task), { title: "Pending title" }),
        },
      },
    };
    phase = "advance";
    refreshItems("owner", slow);
    await vi.waitFor(() => expect(Soup.snapshot(soup, slow)?.version).toBe(10));
    const reconciled = Editor.receive(
      pending,
      Soup.snapshot(soup, slow)!,
    ).model;
    expect(titles(reconciled)).toEqual(["Healthy edit", "Pending title"]);
    expect(titles()).toEqual(["Healthy edit", "New feed revision"]);

    phase = "stale";
    refreshItems("owner", slow);
    await vi.waitFor(() =>
      expect(calls).toContainEqual({ id: slow.workspaceId, version: 10 }),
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
    expect(titles(reconciled)).toEqual(["Healthy edit"]);
    expect(selected()).toBeNull();
    expect(query().fallbacks).toEqual([]);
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
    late.resolve(response(slow, 11, "Late response from removed grant"));
    const beforeStaleWake = discoveries;
    refreshItems("owner", slow);
    await vi.waitFor(() =>
      expect(discoveries).toBeGreaterThan(beforeStaleWake),
    );
    expect(titles(reconciled)).toEqual(["Healthy edit", "Rejoined"]);
    expect(Soup.snapshot(soup, slow)).toBeNull();
    expect(Soup.snapshot(soup, rotated)).toBeNull();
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
    expect(titles(reconciled)).toEqual(["Healthy edit"]);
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
  let soup = Soup.initial;
  const running = Effect.runPromise(
    Stream.runForEach(workspaceItemReplica("owner"), (update) =>
      Effect.sync(() => {
        updates.push(update);
        if (update !== "session-expired") soup = Soup.receive(soup, update);
      }),
    ),
    { signal: controller.signal },
  ).catch((error) => {
    if (!controller.signal.aborted) throw error;
  });
  try {
    await vi.waitFor(() => expect(updates).toContain("unavailable"));
    const cached = Soup.snapshot(soup);
    expect(cached).toEqual({
      source: personal,
      version: 7,
      items: [],
      relations: [],
    });
    expect(Soup.snapshot(soup, shared)).toBeNull();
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
    expect(Soup.snapshot(soup)).toBe(cached);
    expect(
      updates.filter(
        (update) =>
          typeof update === "object" &&
          update &&
          "snapshot" in update &&
          update.snapshot === cached,
      ),
    ).toHaveLength(1);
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
  const otherCache = { ...prior, items: [{ ...item, title: "Other account" }] };
  await itemCache.withStore("readwrite", async (store) => {
    await requestResult(
      store.put({ ...prior, cacheVersion: 5 }, replicaScope("owner", scope)),
    );
  });
  await writeScopedItemCache(
    "other",
    scope,
    otherCache,
    new AbortController().signal,
    () => true,
    false,
  );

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
    if (headers.get(itemsAccountHeader) === "other")
      return new Response(null, { status: 503 });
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
  let soup = Soup.initial;
  const controller = new AbortController();
  const stream = Effect.runPromise(
    Stream.runForEach(workspaceItemReplica("owner"), (update) =>
      Effect.sync(() => {
        if (update !== "session-expired") soup = Soup.receive(soup, update);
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
    expect(contactDirectorySource(soup)._tag).toBe("Fallback");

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
    expect(contactDirectorySource(soup)._tag).toBe("Confirmed");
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
    expect(Soup.snapshot(soup)).toBeNull();
    markBrowserSessionChanged();
    soup = Soup.initial;
    await Effect.runPromise(
      Stream.runForEach(
        Stream.take(workspaceItemReplica("other"), 1),
        (update) =>
          Effect.sync(() => {
            if (update !== "session-expired") soup = Soup.receive(soup, update);
          }),
      ),
    );
    late.resolve(page(rotated, workspaceDirectoryItemsFormat, 13, [recovered]));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(latest?.snapshot).toBeNull();
    expect(Soup.snapshot(soup)).toEqual(otherCache);
    expect(await readScopedItemCache("owner", rotated)).toBeNull();
    expect(await readScopedItemCache("owner", scope)).toBeNull();
    expect(await readScopedItemCache("other", scope)).toEqual(otherCache);
  } finally {
    controller.abort();
    await stream;
    vi.unstubAllGlobals();
  }
});

it("replaces a warm scoped cache with the legacy reader on server rollback", async () => {
  const personal = { ...source(), initial: true };
  const id = crypto.randomUUID();
  const cached = {
    source: personal,
    version: 7,
    items: [
      {
        id,
        kind: "link",
        title: "https://cached.example",
        tagIds: [],
        updatedAt: 1,
      },
    ] satisfies IndexedItem[],
    relations: [],
  };
  const legacy = { ...cached.items[0]!, title: "https://legacy.example" };
  vi.stubGlobal("window", { setInterval: vi.fn(), clearInterval: vi.fn() });
  vi.stubGlobal("document", { visibilityState: "visible" });
  vi.stubGlobal("indexedDB", new IDBFactory());
  const controller = new AbortController();
  const response = Promise.withResolvers<Response>();
  const fetchPage = vi.fn((path: string) =>
    path === itemSourcesApi
      ? Promise.resolve(new Response(null, { status: 404 }))
      : response.promise,
  );
  vi.stubGlobal("fetch", fetchPage);
  await writeScopedItemCache(
    "owner",
    personal,
    cached,
    controller.signal,
    () => true,
    false,
  );
  let soup = Soup.initial;
  const running = Effect.runPromise(
    Stream.runForEach(workspaceItemReplica("owner"), (change) =>
      Effect.sync(() => {
        if (change !== "session-expired") soup = Soup.receive(soup, change);
      }),
    ),
    { signal: controller.signal },
  ).catch((error) => {
    if (!controller.signal.aborted) throw error;
  });
  try {
    await vi.waitFor(() => {
      expect(Soup.snapshot(soup)).toEqual(cached);
      expect(fetchPage).toHaveBeenCalledWith(
        "/api/items/changes?after=0",
        expect.anything(),
      );
    });
    response.resolve(
      Response.json({
        version: 1,
        more: false,
        changes: [{ kind: "item", id, value: legacy }],
      }),
    );
    await vi.waitFor(() => {
      expect(Soup.snapshot(soup)).toEqual({
        version: 1,
        items: [legacy],
        relations: [],
      });
      expect(Soup.snapshot(soup, personal)).toBeNull();
    });
  } finally {
    response.resolve(new Response(null, { status: 503 }));
    controller.abort();
    await running;
    vi.unstubAllGlobals();
  }
});
