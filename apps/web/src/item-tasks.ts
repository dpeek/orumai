import { Schema } from "effect";
import type { ItemIndex } from "./item-sync-contract.ts";
import { itemTagCatalog, itemTagCatalogComplete } from "./item-tag-catalog.ts";
import { compareBinary } from "./replica-records.ts";
import { Task, TaskSnapshot } from "./tasks-contract.ts";

type Snapshot = typeof TaskSnapshot.Type;
const projections = new WeakMap<ItemIndex, Snapshot | null>();
const validVersion = Schema.is(TaskSnapshot.fields.version);
const validTask = Schema.is(Task);

// A missing task or description would look like a deletion to both the
// editor and its screenshot cache. Only publish a complete collection.
const project = (index: ItemIndex): Snapshot | null => {
  const version = index.tasksVersion;
  if (!validVersion(version) || !itemTagCatalogComplete(index)) return null;
  const tasks: Task[] = [];
  const ids = new Set<string>();
  for (const { kind, id, title, updatedAt, tagIds, task } of index.items) {
    if (kind !== "task") continue;
    if (!task || ids.has(id)) return null;
    const row = { ...task, id, title, updatedAt, tagIds };
    if (
      !validTask(row) ||
      !Number.isFinite(row.createdAt) ||
      !Number.isFinite(row.updatedAt)
    )
      return null;
    ids.add(id);
    tasks.push(row);
  }
  tasks.sort((a, b) => b.updatedAt - a.updatedAt || compareBinary(b.id, a.id));
  return { version, tasks, tags: itemTagCatalog(index) };
};

export const tasksFromItems = (index: ItemIndex | null): Snapshot | null => {
  if (!index) return null;
  const cached = projections.get(index);
  if (cached !== undefined) return cached;
  const result = project(index);
  projections.set(index, result);
  return result;
};
