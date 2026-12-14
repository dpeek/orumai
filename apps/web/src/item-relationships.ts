import { Schema } from "effect";
import type { ItemEdge } from "./item-relations-contract.ts";

export const relationships = {
  related: { forward: "Related to", reverse: "Related to" },
  membership: { forward: "Belongs to", reverse: "Contains" },
  dependency: { forward: "Depends on", reverse: "Blocks" },
} as const;

// The existing relatedTo field names the selected item. With no qualifier
// it continues to mean an ordinary, symmetric link in older saved views.
export const TaskRelation = Schema.Literals([
  "dependsOn",
  "blocks",
  "upstreamOf",
  "downstreamOf",
  "belongsTo",
]);
export type TaskRelation = typeof TaskRelation.Type;
// The label reads from each result row towards the selected target. To
// find matching rows, follow the inverse direction from that target.
export const taskRelations = {
  dependsOn: {
    label: relationships.dependency.forward,
    target: "task",
    fromTarget: "blocks",
    transitive: false,
  },
  blocks: {
    label: relationships.dependency.reverse,
    target: "task",
    fromTarget: "dependsOn",
    transitive: false,
  },
  upstreamOf: {
    label: "Upstream of",
    target: "task",
    fromTarget: "dependsOn",
    transitive: true,
  },
  downstreamOf: {
    label: "Downstream of",
    target: "task",
    fromTarget: "blocks",
    transitive: true,
  },
  belongsTo: { label: relationships.membership.forward, target: "project" },
} as const;

export const DependencySide = Schema.Literals(["dependsOn", "blocks"]);
type Side = typeof DependencySide.Type;
export const dependencyEdge = (
  id: string,
  otherId: string,
  side: Side,
): ItemEdge => ({
  kind: "dependency",
  sourceId: side === "dependsOn" ? id : otherId,
  targetId: side === "dependsOn" ? otherId : id,
});

// Starting with many roots lets a whole list resolve its blocked state in
// one traversal, including paths through completed intermediate tasks.
export const dependencyClosure = (
  edges: readonly ItemEdge[],
  roots: ReadonlySet<string>,
  side: Side,
  transitive = true,
): Set<string> => {
  const result = new Set<string>();
  const next = new Map<string, string[]>();
  for (const { kind, sourceId, targetId } of edges) {
    if (kind !== "dependency") continue;
    const from = side === "dependsOn" ? sourceId : targetId;
    const to = side === "dependsOn" ? targetId : sourceId;
    if (roots.has(from)) result.add(to);
    if (!transitive) continue;
    const targets = next.get(from);
    if (targets) targets.push(to);
    else next.set(from, [to]);
  }
  // Set iteration visits newly discovered neighbors once, even for a diamond.
  if (transitive) {
    for (const current of result) {
      for (const target of next.get(current) ?? []) result.add(target);
    }
  }
  return result;
};

export const dependencyNeighbors = (
  edges: readonly ItemEdge[],
  id: string,
  side: Side,
  transitive = false,
): ReadonlySet<string> => {
  const result = dependencyClosure(edges, new Set([id]), side, transitive);
  result.delete(id);
  return result;
};
