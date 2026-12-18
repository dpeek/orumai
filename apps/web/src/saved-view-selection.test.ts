import { expect, it } from "@effect/vitest";
import { Schema } from "effect";
import { IndexedItem, type ItemIndex } from "./item-sync-contract.ts";
import {
  type SavedView,
  SavedViewDefinition,
  taskViewDefinition,
} from "./saved-views-contract.ts";
import { emptyFilters } from "./tasks-filters.ts";
import {
  reconcileSavedView,
  reconcileViewChanges,
  recordViewChange,
  viewsWithChanges,
  savedViewCatalog,
  taskViewCatalog,
} from "./saved-view-selection.ts";

const definition = {
  source: "search",
  query: { query: "launch", type: "tasks", tagIds: [] },
  sort: "title",
  grouped: true,
  layout: "table",
  columns: ["title", "date"],
} as const;
const view: SavedView = {
  id: crypto.randomUUID(),
  name: "Launch",
  revision: crypto.randomUUID(),
  createdAt: 1,
  updatedAt: 2,
  definition,
};
const indexed = (view: SavedView): IndexedItem => ({
  id: view.id,
  title: view.name,
  kind: "view",
  updatedAt: view.updatedAt,
  tagIds: [],
  view,
});

it("keeps typed view definitions attached only to their own item summary", () => {
  const isItem = Schema.is(IndexedItem);
  expect(isItem(indexed(view))).toBe(true);
  for (const override of [
    { kind: "file" },
    { title: "Wrong title" },
    { id: crypto.randomUUID() },
    { updatedAt: 3 },
    { view: undefined },
  ])
    expect(isItem({ ...indexed(view), ...override })).toBe(false);
  const valid = Schema.is(SavedViewDefinition);
  expect(
    valid({
      ...definition,
      query: { ...definition.query, type: "mail", tagIds: [view.id] },
    }),
  ).toBe(false);
  expect(
    valid({
      ...definition,
      query: { ...definition.query, tagIds: [view.id, view.id] },
    }),
  ).toBe(false);
  for (const columns of [
    [],
    ["date"],
    ["title", "date", "kind"],
    ["title", "date", "date"],
    ["title", "assignee"],
  ])
    expect(valid({ ...definition, columns })).toBe(false);
  expect(
    valid({ ...definition, query: { ...definition.query, type: "items" } }),
  ).toBe(false);
});

it("projects only task views into the Tasks sidebar in creation order", () => {
  const task = {
    ...view,
    name: "Upcoming",
    id: crypto.randomUUID(),
    createdAt: 2,
    definition: taskViewDefinition({ filters: emptyFilters, sort: "due" }),
  };
  const index: ItemIndex = {
    version: 42,
    items: [indexed(task), indexed(view)],
    relations: [],
  };
  expect(savedViewCatalog(index)).toEqual([view, task]);
  expect(taskViewCatalog(index)).toEqual([task]);
  expect(savedViewCatalog(null)).toEqual([]);
});

it("adopts renamed, edited or deleted views without reverting new saves or unsaved local changes", () => {
  const edited = { ...definition, sort: "default" as const };
  const latest = {
    ...view,
    revision: crypto.randomUUID(),
    updatedAt: 4,
    name: "Draft",
    definition: edited,
  };
  expect(reconcileSavedView(null, edited, undefined, view)).toBe(view);
  expect(reconcileSavedView(view, definition, view, latest)).toBe(latest);
  expect(reconcileSavedView(view, definition, view, undefined)).toBeNull();
  expect(reconcileSavedView(view, edited, view, undefined)).toBe(view);
  expect(reconcileSavedView(view, edited, view, latest)).toBe(view);
  expect(reconcileSavedView(latest, edited, undefined, undefined)).toBe(latest);
  expect(reconcileSavedView(latest, edited, view, view)).toBe(latest);
  // The write returned after another tab's newer change had already synced.
  expect(reconcileSavedView(view, definition, undefined, latest)).toBe(latest);
  expect(reconcileSavedView(view, edited, undefined, latest)).toBe(view);
});

it("reconciles writes and removals only against the matching workspace row", () => {
  const workspaceId = crypto.randomUUID();
  const local = { ...view, workspaceId };
  const foreign = { ...view, workspaceId: crypto.randomUUID() };
  const confirmed = {
    ...local,
    updatedAt: 3,
    revision: crypto.randomUUID(),
    name: "Confirmed",
  };
  const changes = recordViewChange([], confirmed);
  expect(viewsWithChanges([local, foreign], changes)).toEqual([
    confirmed,
    foreign,
  ]);
  expect(reconcileViewChanges(changes, [local], [foreign])).toEqual(changes);

  // The catalog observed the write and a subsequent deletion while its
  // response was in flight. A late reply must not resurrect the row.
  const removed = reconcileViewChanges(
    [],
    [confirmed, foreign],
    [foreign],
    undefined,
    (row) => row.workspaceId === workspaceId,
  );
  expect(
    viewsWithChanges([foreign], recordViewChange(removed, confirmed)),
  ).toEqual([foreign]);
  expect(viewsWithChanges([foreign], recordViewChange(removed, local))).toEqual(
    [foreign],
  );
});
