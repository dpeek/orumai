import { expect, it } from "@effect/vitest";
import { vi } from "vitest";
import type { StoredFile } from "./files-contract.ts";
import {
  homeDocumentWindowMs,
  projectActiveTasks,
  projectRecentDocuments,
} from "./home-contract.ts";
import {
  initial,
  Message,
  recordPath,
  selectionIncluded,
  update,
  workspaceHome,
} from "./home.ts";
import type { Task } from "./tasks-contract.ts";

vi.mock("@orumai/ui", () => ({
  mailIconPaths: [],
  taskIconPaths: [],
}));

const now = Date.UTC(2026, 11, 4);
const itemId = (number: number) =>
  `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const file = (
  number: number,
  updatedAt: number,
  name = `Document ${number}`,
): StoredFile => {
  const id = itemId(number);
  return {
    id,
    revision: id,
    updatedAt,
    createdAt: 0,
    name,
    authored: true,
    size: 10,
    mediaType: "text/markdown",
    tagIds: [],
    previewType: null,
  };
};

const task = (number: number, fields: Partial<Task> = {}): Task => ({
  id: itemId(number),
  revision: itemId(number),
  title: `Task ${number}`,
  description: "",
  status: "not-started",
  priority: null,
  dueOn: null,
  tagIds: [],
  author: "oru",
  assignee: "owner",
  createdAt: 0,
  updatedAt: now,
  latestRun: null,
  ...fields,
});

const snapshot = (version: number, tasks: Task[]) =>
  Message.TasksSnapshotChanged({ snapshot: { version, tasks, tags: [] } });
const filesMiss = update(initial, Message.FilesCacheMissed()).model;
const coldHome = update(filesMiss, Message.TasksCacheMissed()).model;

it("projects only authored documents in the inclusive window, newest first with descending IDs for ties", () => {
  const since = now - homeDocumentWindowMs;
  const oldest = file(1, since);
  const newest = file(2, now);
  const older = file(3, since - 1);
  const future = file(4, now + 1);
  const upload = { ...file(5, now), authored: false };
  const files = [oldest, older, newest, future, upload];
  expect(projectRecentDocuments(files, now)).toEqual([
    { id: newest.id, title: newest.name, updatedAt: now },
    { id: oldest.id, title: oldest.name, updatedAt: since },
  ]);

  const ties = [8, 6, 7, 9, 10].map((number) => file(number, since + 1));
  expect(
    projectRecentDocuments([...files, ...ties], now).map(({ id }) => id),
  ).toEqual([newest.id, ...[10, 9, 8, 7].map((number) => file(number, 0).id)]);
});

it("keeps newer local documents when a cold request completes and refreshes only tasks and mail", () => {
  const currentTime = Date.now();
  const original = file(1, currentTime);
  const old = file(2, currentTime - homeDocumentWindowMs - 1000);
  const selection = { source: "documents", id: original.id } as const;
  const index = (version: number, files: StoredFile[]) =>
    Message.FilesIndexChanged({ index: { version, files, tags: [] } });

  expect(update(initial, Message.RefreshRequested()).commands).toBeUndefined();
  const cold = update(coldHome, Message.RefreshRequested());
  expect(cold.commands?.[0]?.args).toMatchObject({ source: null });
  const request = cold.model.request!;
  const cached = update(cold.model, index(1, [original, old]));
  expect(cached.commands).toBeUndefined();
  expect(selectionIncluded(selection, cached.model.feed)).toBe(true);
  const renamed = { ...original, name: "Renamed" };
  const eligible = { ...old, updatedAt: currentTime };
  const live = update(cached.model, index(2, [renamed, eligible]));
  expect(live.commands).toBeUndefined();
  expect(live.model.feed.documents?.map(({ title }) => title)).toEqual([
    eligible.name,
    renamed.name,
  ]);
  expect(update(live.model, index(1, [original])).model).toBe(live.model);

  const loaded = update(
    live.model,
    Message.Loaded({ request, feed: { tasks: [], documents: [], mail: null } }),
  ).model;
  expect(loaded.feed).toEqual({
    tasks: [],
    documents: live.model.feed.documents,
    mail: null,
  });
  const deleted = update(loaded, index(3, []));
  expect(deleted.commands).toBeUndefined();
  expect(deleted.model.feed.documents).toEqual([]);
  expect(selectionIncluded(selection, deleted.model.feed)).toBe(false);
  expect(
    update(deleted.model, Message.RefreshRequested()).commands?.[0]?.args,
  ).toMatchObject({ source: "tasks-and-mail" });
  expect(
    update(deleted.model, Message.Retried({ source: "mail" })).commands?.[0]
      ?.args,
  ).toMatchObject({ source: "mail" });
  expect(
    update(deleted.model, Message.Retried({ source: "documents" })).commands,
  ).toBeUndefined();
  expect(
    update(initial, Message.Loaded({ request, feed: loaded.feed })).model,
  ).toBe(initial);
});

it("ignores a pending response after mail access changes and keeps a confirmed empty index", () => {
  const empty = update(
    update(initial, Message.TasksCacheMissed()).model,
    Message.FilesIndexChanged({ index: { version: 0, files: [], tags: [] } }),
  ).model;
  const pending = update(empty, Message.RefreshRequested());
  const access = update(
    pending.model,
    Message.MailAccessChanged({ refresh: true }),
  );
  expect(access.commands?.[0]?.args).toMatchObject({
    source: "tasks-and-mail",
  });
  expect(
    update(
      access.model,
      Message.Loaded({
        request: pending.model.request!,
        feed: { mail: null, documents: null },
      }),
    ).model,
  ).toBe(access.model);
  expect(
    update(
      access.model,
      Message.Loaded({
        request: access.model.request!,
        feed: { tasks: null, mail: [] },
      }),
    ).model.feed,
  ).toEqual({ tasks: null, documents: [], mail: [] });
});

it("projects up to five active Me tasks in descending update and ID order", () => {
  const newest = task(1, {
    updatedAt: now + 1,
    status: "in-review",
    dueOn: "2027-01-10",
  });
  const ties = [5, 2, 4, 7, 6, 3].map((number) => task(number));
  const rows = projectActiveTasks([
    ...ties,
    task(8, { status: "completed" }),
    task(9, { status: "canceled" }),
    task(10, { assignee: "oru" }),
    task(11, { assignee: null }),
    newest,
  ]);
  expect(rows.map(({ id }) => id)).toEqual([1, 7, 6, 5, 4].map(itemId));
  expect(rows[0]).toEqual({
    id: newest.id,
    title: newest.title,
    status: newest.status,
    dueOn: newest.dueOn,
    updatedAt: newest.updatedAt,
  });
});

it.each(["tasks", "documents"])(
  "waits for both caches when %s arrives first and requests only mail",
  (first) => {
    const tasks = snapshot(0, []);
    const files = Message.FilesIndexChanged({
      index: { version: 0, files: [], tags: [] },
    });
    const [early, late] = first === "tasks" ? [tasks, files] : [files, tasks];
    const waiting = update(initial, early).model;
    expect(
      update(waiting, Message.RefreshRequested()).commands,
    ).toBeUndefined();
    const warm = update(waiting, late).model;
    expect(warm.feed).toEqual({ tasks: [], documents: [] });
    const pending = update(warm, Message.RefreshRequested());
    expect(pending.commands?.[0]?.args).toMatchObject({ source: "mail" });
    const blocked = update(
      pending.model,
      Message.Loaded({ request: pending.model.request!, feed: { mail: null } }),
    ).model;
    expect(blocked.feed).toEqual({ tasks: [], documents: [], mail: null });
    expect(
      update(blocked, Message.Retried({ source: "mail" })).commands?.[0]?.args,
    ).toMatchObject({ source: "mail" });
  },
);

it.each(["before", "after"])(
  "uses confirmed tasks when the fallback responds %s the snapshot",
  (order) => {
    const original = task(1);
    const local = { ...original, title: "From Tasks" };
    const pending = update(coldHome, Message.RefreshRequested());
    const loaded = Message.Loaded({
      request: pending.model.request!,
      feed: { tasks: [original], documents: [], mail: null },
    });
    const received = snapshot(1, [local]);
    const [first, last] =
      order === "before" ? [loaded, received] : [received, loaded];
    const warm = update(update(pending.model, first).model, last).model;
    expect(warm.feed).toEqual({
      tasks: projectActiveTasks([local]),
      documents: [],
      mail: null,
    });
    expect(
      update(warm, Message.RefreshRequested()).commands?.[0]?.args,
    ).toMatchObject({ source: "documents-and-mail" });
  },
);

it("applies newer task snapshots through reconnect without refreshing the other sources", () => {
  const original = task(1);
  const selection = { source: "tasks", id: original.id } as const;
  const warm = update(coldHome, snapshot(1, [original])).model;
  expect(update(warm, Message.TasksCacheMissed()).model).toBe(warm);
  expect(update(warm, Message.TasksRefreshRequested()).model).toBe(warm);
  const created = task(2, { status: "in-progress" });
  const renamed = { ...original, title: "Renamed" };
  const changed = update(warm, snapshot(2, [renamed, created]));
  expect(changed.commands).toBeUndefined();
  expect(changed.model.feed.tasks?.map(({ title }) => title)).toEqual([
    created.title,
    renamed.title,
  ]);
  expect(selectionIncluded(selection, changed.model.feed)).toBe(true);
  expect(update(changed.model, snapshot(1, [])).model).toBe(changed.model);

  const completed = { ...renamed, status: "completed" } as const;
  const finished = update(changed.model, snapshot(3, [completed, created]));
  expect(finished.commands).toBeUndefined();
  expect(selectionIncluded(selection, finished.model.feed)).toBe(false);
  const reassigned = { ...created, assignee: "oru" } as const;
  const moved = update(finished.model, snapshot(4, [completed, reassigned]));
  expect(moved.model.feed.tasks).toEqual([]);
  const restored = update(moved.model, snapshot(5, [created])).model;
  const deleted = update(restored, snapshot(6, []));
  expect(deleted.commands).toBeUndefined();
  expect(deleted.model.feed.tasks).toEqual([]);
  expect(
    update(deleted.model, Message.Retried({ source: "tasks" })).commands,
  ).toBeUndefined();
});

it("queues only a Tasks fallback when a cold task change arrives during a Home request", () => {
  const cold = update(coldHome, Message.RefreshRequested()).model;
  const queued = update(cold, Message.TasksRefreshRequested()).model;
  const loaded = Message.Loaded({
    request: cold.request!,
    feed: { tasks: [] },
  });
  expect(update(queued, loaded).commands?.[0]?.args).toMatchObject({
    source: "tasks",
  });
  expect(
    update(update(queued, snapshot(0, [])).model, loaded).commands,
  ).toBeUndefined();
});

it("keeps initial workspace items in Home and scopes other items with the same ID", () => {
  const row = { id: itemId(3), source: "tasks" as const };
  const workspaceId = itemId(4);
  expect(recordPath({ ...row, workspaceId, initial: true })).toBe(
    recordPath(row),
  );
  expect(recordPath({ ...row, workspaceId, initial: false })).toBe(
    `/app/workspace-items/${workspaceId}/${row.id}`,
  );
});

it("filters before limiting Home and hides labels for a single active workspace", () => {
  const mine = {
    workspaceId: itemId(1),
    initial: true,
    name: "Mine",
    accessRevision: "a".repeat(32),
  };
  const team = {
    workspaceId: itemId(2),
    initial: false,
    name: "Team",
    accessRevision: "b".repeat(32),
  };
  const sources = [mine, team];
  const feed = {
    tasks: projectActiveTasks([task(3)]),
    documents: projectRecentDocuments(
      [4, 5, 6, 7, 8].map((n) => file(n, now)),
      now,
    ),
  };
  const shared = file(4, now - 1, "Team plan");
  const sync = {
    [team.workspaceId]: {
      source: team,
      status: "ready" as const,
      progress: 1,
      snapshot: {
        version: 1,
        filesVersion: 1,
        source: team,
        relations: [],
        items: [
          {
            id: shared.id,
            title: shared.name,
            tagIds: [],
            updatedAt: shared.updatedAt,
            kind: "file" as const,
            file: shared,
          },
        ],
      },
    },
  };
  const only = [team.workspaceId];
  expect(workspaceHome(feed, null, {}, now, only)).toMatchObject({
    loading: true,
    documents: [],
    tasks: [],
  });
  expect(
    workspaceHome(feed, sources, sync, now, [mine.workspaceId]),
  ).toBeNull();
  const teamHome = workspaceHome(feed, sources, sync, now, only)!;
  expect(teamHome.tasks).toEqual([]);
  expect(teamHome.documents).toEqual([
    {
      id: shared.id,
      title: shared.name,
      updatedAt: shared.updatedAt,
      initial: false,
      workspaceId: team.workspaceId,
    },
  ]);
  expect(
    workspaceHome(feed, sources, sync, now)?.documents.map(
      (row) => row.workspaceName,
    ),
  ).toEqual(Array(5).fill("Mine"));
});
