import { expect, it } from "@effect/vitest";
import { detailCollections } from "./detail-collections.ts";
import { relatedItems } from "./item-query.ts";
import type { IndexedItem } from "./item-sync-contract.ts";

const item = (kind: IndexedItem["kind"], title: string): IndexedItem => ({
  kind,
  title,
  id: crypto.randomUUID(),
  tagIds: [],
  updatedAt: 1,
});
const first = item("project", "First");
const second = item("project", "Second");
const a = item("file", "A");
const b = item("file", "B");
const task = item("task", "Task");
const index = {
  version: 1,
  items: [first, second, a, b, task],
  relations: [
    { firstId: first.id, secondId: a.id },
    { firstId: b.id, secondId: first.id },
    { firstId: first.id, secondId: task.id },
    { firstId: second.id, secondId: b.id },
  ],
  tags: [],
};

it("binds the same sections to each current item and keeps each link in just one collection", () => {
  const groups = (id: string) =>
    detailCollections(relatedItems(index, id), ["file"]).map(
      ({ kind, rows }) => [kind, rows.map((row) => row.title)],
    );
  expect(groups(first.id)).toEqual([
    ["file", ["A", "B"]],
    [null, ["Task"]],
  ]);
  expect(groups(second.id)).toEqual([
    ["file", ["B"]],
    [null, []],
  ]);
  expect(groups(task.id)).toEqual([
    ["file", []],
    [null, ["First"]],
  ]);
  const rows = relatedItems(index, first.id);
  expect(detailCollections(rows)).toEqual([{ kind: null, rows }]);
});
