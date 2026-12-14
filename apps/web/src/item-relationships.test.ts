import { expect, it } from "@effect/vitest";
import { dependencyEdge, dependencyNeighbors } from "./item-relationships.ts";

it("stores one edge for both ways of describing a dependency", () => {
  const forward = dependencyEdge("ship", "test", "dependsOn");
  expect(forward).toEqual({
    kind: "dependency",
    sourceId: "ship",
    targetId: "test",
  });
  expect(dependencyEdge("test", "ship", "blocks")).toEqual(forward);
});

it("keeps direct links separate from upstream and downstream chains", () => {
  const edges = [
    dependencyEdge("ship", "docs", "dependsOn"),
    dependencyEdge("ship", "tests", "dependsOn"),
    dependencyEdge("docs", "build", "dependsOn"),
    dependencyEdge("tests", "build", "dependsOn"),
  ];
  expect(dependencyNeighbors(edges, "ship", "dependsOn")).toEqual(
    new Set(["docs", "tests"]),
  );
  expect(dependencyNeighbors(edges, "ship", "dependsOn", true)).toEqual(
    new Set(["docs", "tests", "build"]),
  );
  expect(dependencyNeighbors(edges, "build", "blocks", true)).toEqual(
    new Set(["docs", "tests", "ship"]),
  );
  expect(dependencyNeighbors(edges, "ship", "blocks", true).size).toBe(0);
  expect(
    dependencyNeighbors(
      [...edges, dependencyEdge("build", "ship", "dependsOn")],
      "ship",
      "blocks",
      true,
    ),
  ).toEqual(new Set(["docs", "tests", "build"]));
});
