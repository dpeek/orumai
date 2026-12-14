import { afterEach, expect, it, vi } from "@effect/vitest";
import { IDBFactory } from "fake-indexeddb";
import { itemCache } from "./item-cache.ts";
import type { IndexedItem } from "./item-sync-contract.ts";
import {
  beginTaskImageRead,
  resolveTaskImage,
  taskImageCacheLimit,
} from "./tasks-cache.ts";
import { taskScreenshotMarkdown } from "./task-image-markdown.ts";
import { readImages } from "./task-image-sidecar.ts";

afterEach(() => vi.unstubAllGlobals());

const makeTask = (id = crypto.randomUUID(), description = ""): IndexedItem => ({
  kind: "task",
  id,
  title: "Replica fixture",
  updatedAt: 1,
  tagIds: [],
  task: {
    revision: crypto.randomUUID(),
    description,
    status: "not-started",
    assignee: "owner",
    author: "owner",
    createdAt: 1,
    priority: null,
    dueOn: null,
    latestRun: null,
  },
});

it("keeps a confirmed empty account and protects account cleanup from late snapshots", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const signal = new AbortController();
  const owner = {
    version: 3,
    tasksVersion: 1,
    items: [makeTask()],
    relations: [],
  };
  const empty = { version: 0, tasksVersion: 0, items: [], relations: [] };
  await itemCache.write("owner", owner, signal.signal);
  await itemCache.write(
    "owner",
    { ...owner, version: 2, items: [] },
    signal.signal,
  );
  expect(await itemCache.read("owner")).toEqual(owner);
  expect(await itemCache.read("pilot")).toBeNull();
  await itemCache.write("pilot", empty, signal.signal);
  let current = true;
  const late = itemCache.write(
    "owner",
    { ...owner, version: 4 },
    signal.signal,
    () => current,
  );
  current = false;
  await itemCache.clear("pilot");
  await late;
  expect(await itemCache.read("pilot")).toEqual(empty);
  expect(await itemCache.read("owner")).toBeNull();

  await itemCache.clear();
  await itemCache.write("owner", owner, signal.signal, () => current);
  expect(await itemCache.read("owner")).toBeNull();
  expect(await itemCache.read("pilot")).toBeNull();
});

const imageFixture = () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const accountId = "owner";
  const taskId = crypto.randomUUID();
  const image = (imageId = crypto.randomUUID()) => ({
    accountId,
    taskId,
    version: 1,
    imageId,
  });
  const snapshot = async (
    version: number,
    ids: string[] | null,
    tasksVersion: number | null = version,
  ) =>
    itemCache.write(
      accountId,
      {
        version,
        tasksVersion,
        items: ids
          ? [
              makeTask(
                taskId,
                ids
                  .map((id) => taskScreenshotMarkdown(taskId, id, "Fixture"))
                  .join("\n\n"),
              ),
            ]
          : [],
        relations: [],
      },
      new AbortController().signal,
    );
  const current = () => true;
  type Image = ReturnType<typeof image>;
  const begin = async (target: Image) => {
    const lease = await beginTaskImageRead(target, current);
    expect(lease).not.toBeNull();
    return lease!;
  };
  const body = new Blob(["fixture"], { type: "image/png" });
  const read = async (target: Image) =>
    resolveTaskImage(
      target,
      await begin(target),
      { kind: "unavailable" },
      current,
    );
  const save = async (
    target: Image,
    data = body,
    lease?: Awaited<ReturnType<typeof begin>>,
  ) =>
    resolveTaskImage(
      target,
      lease ?? (await begin(target)),
      { kind: "loaded", body: data },
      current,
    );
  return { image, snapshot, body, begin, current, read, save };
};

it("keeps a warm screenshot through transient failures and invalidates only the confirmed 404", async () => {
  const { image, snapshot, body, begin, current, read, save } = imageFixture();
  const linked = image();
  const other = image();
  await snapshot(1, [linked.imageId, other.imageId]);
  expect(await read(linked)).toBeNull();
  await save(linked);
  expect(await (await read(linked))?.text()).toBe("fixture");
  const pending = await begin(linked);
  const unrelated = await begin(other);
  await resolveTaskImage(
    linked,
    await begin(linked),
    { kind: "missing" },
    current,
  );
  expect(await save(linked, body, pending)).toBeNull();
  expect(await read(linked)).toBeNull();
  expect(await save(other, body, unrelated)).toBe(body);
});

it("prunes unlinked and deleted task images and prevents late responses after cleanup", async () => {
  const { image, snapshot, body, begin, current, read, save } = imageFixture();
  const unlinked = image();
  const deleted = image();
  await snapshot(1, [unlinked.imageId, deleted.imageId]);
  await save(unlinked);
  await save(deleted);
  const first = await begin(unlinked);
  const second = await begin(deleted);
  await snapshot(2, [deleted.imageId]);
  expect(await save(unlinked, body, first)).toBeNull();
  expect(await beginTaskImageRead(unlinked, current)).toBeNull();
  expect(await (await read(deleted))?.text()).toBe("fixture");
  await snapshot(3, null);
  expect(await save(deleted, body, second)).toBeNull();
  await snapshot(4, [unlinked.imageId, deleted.imageId]);
  expect(await read(unlinked)).toBeNull();
  expect(await read(deleted)).toBeNull();
  const pending = await begin(unlinked);
  await itemCache.clear("another-account");
  await snapshot(1, [unlinked.imageId]);
  await begin(unlinked);
  expect(await save(unlinked, body, pending)).toBeNull();
  const lease = await begin(unlinked);
  expect(
    await resolveTaskImage(
      unlinked,
      lease,
      { kind: "loaded", body },
      () => false,
    ),
  ).toBeNull();
  expect(await read(unlinked)).toBeNull();
});

it("renders an oversized response without saving it and evicts least recently used bytes", async () => {
  const { image, snapshot, read, save } = imageFixture();
  const images = Array.from({ length: 18 }, () => image());
  await snapshot(
    1,
    images.map(({ imageId }) => imageId),
  );
  const oversize = new Blob([new Uint8Array(taskImageCacheLimit + 1)], {
    type: "image/png",
  });
  expect(await save(images[17]!, oversize)).toBe(oversize);
  expect(await read(images[17]!)).toBeNull();
  const full = new Blob([new Uint8Array(taskImageCacheLimit)], {
    type: "image/jpeg",
  });
  for (const item of images.slice(0, 16)) await save(item, full);
  expect((await read(images[0]!))?.size).toBe(full.size);
  await save(images[16]!, full);
  expect(await read(images[1]!)).toBeNull();
  expect((await read(images[0]!))?.size).toBe(full.size);
});

it("keeps bytes across partial indexes but requires a complete reference before serving them offline", async () => {
  const { image, snapshot, read, save } = imageFixture();
  const linked = image();
  await snapshot(10, [linked.imageId], 2);
  await save(linked);
  await snapshot(11, null, null);
  expect(await read(linked)).toBeNull();
  const { task: _, ...missing } = makeTask();
  await itemCache.write(
    "owner",
    {
      version: 12,
      tasksVersion: 3,
      items: [missing],
      relations: [],
    },
    new AbortController().signal,
  );
  expect(await read(linked)).toBeNull();
  await snapshot(13, [linked.imageId], 4);
  expect(await (await read(linked))?.text()).toBe("fixture");
});

it("uses the Tasks version for local writes, cross-tab pruning and late responses", async () => {
  const { image, snapshot, read, save, begin, current, body } = imageFixture();
  const linked = { ...image(), version: 5 };
  await snapshot(20, [], 4);
  const lease = await begin(linked);
  await snapshot(21, [linked.imageId], 5);
  expect(await save(linked, body, lease)).toBe(body);
  await snapshot(20, null, 4);
  await snapshot(22, null, 4);
  await snapshot(23, [linked.imageId], 5);
  expect(await (await read(linked))?.text()).toBe("fixture");
  const pending = await begin(linked);
  await snapshot(24, null, 6);
  await snapshot(25, null, null);
  expect(await save(linked, body, pending)).toBeNull();
  await snapshot(26, [linked.imageId], 5);
  expect(await save(linked, body, pending)).toBeNull();
  expect(await beginTaskImageRead(linked, current)).toBeNull();
  await snapshot(27, [linked.imageId], 7);
  expect(await read(linked)).toBeNull();
});

it("discards both image pruning and index changes if the session changes during reconciliation", async () => {
  const { image, snapshot, read, save } = imageFixture();
  const linked = image();
  await snapshot(1, [linked.imageId]);
  await save(linked);
  const current = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
  await itemCache.write(
    "owner",
    {
      version: 2,
      tasksVersion: 2,
      items: [],
      relations: [],
    },
    new AbortController().signal,
    current,
  );
  expect((await itemCache.read("owner"))?.version).toBe(1);
  expect(await (await read(linked))?.text()).toBe("fixture");
  expect(
    await itemCache.withStore("readonly", (store) =>
      readImages(store, "owner"),
    ),
  ).toMatchObject({ version: 1, entries: [{ imageId: linked.imageId }] });
});
