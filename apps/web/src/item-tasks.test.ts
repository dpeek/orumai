import { expect, it } from "@effect/vitest";
import { Schema } from "effect";
import type {
  IndexedItem,
  IndexedTask,
  ItemIndex,
} from "./item-sync-contract.ts";
import { tasksFromItems } from "./item-tasks.ts";
import { searchLimit } from "./search-contract.ts";
import { TaskSnapshot } from "./tasks-contract.ts";

const snapshot = (...items: IndexedItem[]): ItemIndex => ({
  version: 78,
  tasksVersion: 15,
  items,
  relations: [],
});
const task: IndexedTask = {
  revision: crypto.randomUUID(),
  description: "## Next steps\n\nWrite **tests**.",
  status: "in-review",
  priority: "high",
  dueOn: "2027-02-28",
  author: "owner",
  assignee: "oru",
  createdAt: 1,
  projectId: crypto.randomUUID(),
  latestRun: {
    id: crypto.randomUUID(),
    phase: "finished",
    startedAt: 2,
    updatedAt: 3,
    expiresAt: null,
    finishedAt: 3,
    outcome: "published",
    summary: "Ready",
    reason: null,
    deploymentUrl: null,
    reviewUrl: "https://example.com/changes/1",
  },
};
const item: IndexedItem = {
  id: crypto.randomUUID(),
  kind: "task",
  title: "Publish",
  tagIds: [],
  updatedAt: 20,
  task,
};
const tag: IndexedItem = {
  kind: "tag",
  id: crypto.randomUUID(),
  title: "Work",
  updatedAt: 0,
  tagIds: [],
};

it("preserves task details, projects and latest runs using the Tasks version and sorted tag catalog", () => {
  const tagged = { ...item, tagIds: [tag.id] };
  const other = { ...tag, id: crypto.randomUUID(), title: "archive" };
  const file = { ...tag, kind: "file" as const, id: crypto.randomUUID() };
  const index = snapshot(tagged, tag, file, other);
  Object.freeze(index.items);
  const result = tasksFromItems(index);
  expect(Schema.is(TaskSnapshot)(result)).toBe(true);
  expect(result).toEqual({
    version: 15,
    tasks: [
      {
        ...task,
        id: item.id,
        title: "Publish",
        updatedAt: 20,
        tagIds: [tag.id],
      },
    ],
    tags: [
      { id: other.id, name: "archive" },
      { id: tag.id, name: "Work" },
    ],
  });
  expect(tasksFromItems(index)).toBe(result);
  const changed = snapshot({ ...item, title: "Edited" });
  expect(tasksFromItems(changed)?.tasks[0]?.title).toBe("Edited");
});

it("orders the full collection by updated time then descending binary ID", () => {
  const rows = Array.from({ length: searchLimit + 1 }, (_, i) => ({
    ...item,
    id: `10000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  }));
  rows.push(
    { ...item, id: "A0000000-0000-4000-8000-000000000000" },
    { ...item, id: "a0000000-0000-4000-8000-000000000001" },
  );
  const newest = { ...item, updatedAt: 21 };
  const projected = tasksFromItems(snapshot(...rows, newest));
  expect(projected?.tasks.map(({ id }) => id)).toEqual([
    newest.id,
    ...rows.map(({ id }) => id).toReversed(),
  ]);
});

it("distinguishes an empty version-zero account from missing and invalid coverage", () => {
  const empty = { version: 92, items: [], relations: [] };
  expect(tasksFromItems({ ...empty, tasksVersion: 0 })).toEqual({
    version: 0,
    tasks: [],
    tags: [],
  });
  expect(tasksFromItems(null)).toBeNull();
  expect(tasksFromItems(empty)).toBeNull();
  for (const tasksVersion of [null, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])
    expect(tasksFromItems({ ...empty, tasksVersion })).toBeNull();
});

it("rejects a partial list when a single task or its tag catalog is invalid", () => {
  const { task: _, ...missing } = { ...item, id: crypto.randomUUID() };
  for (const index of [
    snapshot(item, missing),
    snapshot(item, item),
    snapshot({ ...item, updatedAt: Number.NaN }),
    snapshot(item, {
      ...missing,
      task: { ...task, createdAt: Number.POSITIVE_INFINITY },
    }),
    snapshot(item, { ...missing, task: { ...task, revision: "bad revision" } }),
    snapshot(item, { ...missing, task: { ...task, dueOn: "2027-02-29" } }),
    snapshot(item, {
      ...missing,
      task: { ...task, projectId: "not a project" },
    }),
    snapshot(item, { ...tag, title: "" }),
    snapshot({ ...item, tagIds: [tag.id] }),
    { ...snapshot(item), tagsComplete: false },
  ])
    expect(tasksFromItems(index)).toBeNull();
});
