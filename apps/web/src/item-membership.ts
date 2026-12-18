import { Schema } from "effect";
import { ItemId } from "./items-contract.ts";
import type { IndexedItem, ItemIndex } from "./item-sync-contract.ts";
import { dependencyNeighbors } from "./item-relationships.ts";

export const matchesItemTags = (
  itemTags: readonly string[],
  selected: ReadonlySet<string>,
) => !selected.size || itemTags.some((id) => selected.has(id));

export const inTaskProject = (
  task: { projectId?: string | null } | undefined,
  project: string,
) => task?.projectId === project;

// Detail editors and row actions need the full set of neighbors, including
// rows past Search's result limit. Only the source ID belongs in a saved view.
export const RelationMembers = Schema.Struct({
  source: ItemId,
  version: Schema.Natural,
  ids: Schema.Record(ItemId, Schema.Literal(true)),
});
export type RelationMembers = typeof RelationMembers.Type;

const addTaskRelationships = (
  index: ItemIndex,
  source: IndexedItem,
  ids: Record<string, true>,
) => {
  if (source.kind === "task") {
    const edges = index.edges ?? [];
    for (const side of ["dependsOn", "blocks"] as const)
      for (const id of dependencyNeighbors(edges, source.id, side))
        ids[id] = true;
  } else if (source.kind === "project" || source.kind === "tag") {
    for (const item of index.items) {
      if (item.kind !== "task") continue;
      const assigned =
        source.kind === "project"
          ? inTaskProject(item.task, source.id)
          : item.tagIds.includes(source.id);
      if (assigned) ids[item.id] = true;
    }
  }
};

const membership = (scope: "links" | "tasks") => {
  const memberIndexes = new WeakMap<RelationMembers, ItemIndex>();
  return (
    index: ItemIndex | null,
    source: string | null | undefined,
    previous?: RelationMembers | null,
  ): RelationMembers | null => {
    if (!index || !source) return null;
    if (previous?.source === source && memberIndexes.get(previous) === index)
      return previous;
    const ids: Record<string, true> = {};
    const item = index.items.find((item) => item.id === source);
    if (item) {
      for (const { firstId, secondId } of index.relations) {
        if (firstId === source) ids[secondId] = true;
        if (secondId === source) ids[firstId] = true;
      }
      if (scope === "tasks") addTaskRelationships(index, item, ids);
    }
    const members = { source, version: index.version, ids };
    memberIndexes.set(members, index);
    return members;
  };
};

export const relationMembers = membership("links");
export const taskRelationMembers = membership("tasks");

export const matchesRelation = (
  id: string,
  source: string | null | undefined,
  members: RelationMembers | null | undefined,
) => !source || (members?.source === source && members.ids[id] === true);
