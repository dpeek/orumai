import { expect, it } from "@effect/vitest";
import type { IndexedItem, ItemIndex } from "./item-sync-contract.ts";
import { itemTagCatalog, itemTagCatalogComplete } from "./item-tag-catalog.ts";
import { tagNameLimit } from "./items-contract.ts";
import { searchLimit } from "./search-contract.ts";

const tag = (title: string): IndexedItem => ({
  id: crypto.randomUUID(),
  kind: "tag",
  title,
  updatedAt: 0,
  tagIds: [],
});
const index = (...items: IndexedItem[]): ItemIndex => ({
  version: 1,
  relations: [],
  items,
});

it("derives every tag in normalized binary order without mutating the snapshot", () => {
  const rows = [
    "Ａlpha",
    "beta",
    ...Array.from(
      { length: searchLimit + 1 },
      (_, i) => `Tag ${String(i).padStart(3, "0")}`,
    ),
    "Zeta",
    "\ue000",
    "😀",
  ].map(tag);
  const task: IndexedItem = {
    ...tag("Task"),
    kind: "task",
    tagIds: [rows[0]!.id],
  };
  const snapshot = index(task, ...rows.toReversed());
  Object.freeze(snapshot.items);
  const tags = itemTagCatalog(snapshot);
  expect(tags).toEqual(rows.map(({ id, title }) => ({ id, name: title })));
  expect(itemTagCatalogComplete(snapshot)).toBe(true);
  expect(itemTagCatalog(snapshot)).toBe(tags);
});

it("isolates equal-version snapshots and reflects renames and deletions", () => {
  const original = tag("Planning");
  const snapshot = index(original);
  const renamed = index({ ...original, title: "Launch" });
  expect(itemTagCatalog(snapshot)).toEqual([
    { id: original.id, name: "Planning" },
  ]);
  expect(itemTagCatalog(renamed)).toEqual([
    { id: original.id, name: "Launch" },
  ]);
  expect(itemTagCatalog(index())).toEqual([]);
  expect(itemTagCatalogComplete(index())).toBe(true);
});

it("flags malformed rows, orphan assignments and incomplete server coverage", () => {
  const valid = tag("Valid");
  for (const row of [
    tag(""),
    tag(" Untrimmed"),
    tag("x".repeat(tagNameLimit + 1)),
    { ...tag("Invalid key"), id: "bad" },
    { ...valid, title: "Duplicate key" },
    { ...tag("Orphan"), kind: "task" as const, tagIds: [crypto.randomUUID()] },
  ]) {
    const partial = index(valid, row);
    expect(itemTagCatalog(partial)).toEqual([
      { id: valid.id, name: valid.title },
    ]);
    expect(itemTagCatalogComplete(partial)).toBe(false);
  }
  expect(itemTagCatalogComplete({ ...index(valid), tagsComplete: false })).toBe(
    false,
  );
});
