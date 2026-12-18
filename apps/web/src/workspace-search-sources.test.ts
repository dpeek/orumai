import { expect, it } from "@effect/vitest";
import {
  mergeWorkspaceResults,
  workspaceQuery,
} from "./workspace-search-sources.ts";
import * as Soup from "./soup.ts";
import type { ItemSource, WorkspaceItemSync } from "./item-sync-contract.ts";

it("keeps local results and sends only the incomplete workspace to fallback", () => {
  const sources: ItemSource[] = ["Private", "Shared"].map((name, index) => ({
    workspaceId: crypto.randomUUID(),
    accessRevision: "a".repeat(32),
    initial: index === 0,
    name,
  }));
  const [first, second] = sources as [ItemSource, ItemSource];
  const id = crypto.randomUUID();
  const synced = (
    source: ItemSource,
    title: string,
    filesVersion: number | null,
  ): WorkspaceItemSync => ({
    source,
    status: "ready",
    progress: 7,
    snapshot: {
      source,
      version: 7,
      filesVersion,
      items: [{ id, kind: "file", title, tagIds: [], updatedAt: 1 }],
      relations: [],
    },
  });
  const indexes = {
    [first.workspaceId]: synced(first, "Private record", 7),
    [second.workspaceId]: synced(second, "Partial record", null),
  };
  const soup = { ...Soup.initial, sources, workspaceSync: indexes };
  const filters = {
    type: "files",
    query: "record",
    tagIds: [],
    workspaceIds: [],
    sort: "title",
  } as const;
  const query = workspaceQuery([], soup, filters, false);
  expect(query.fallbacks.map(({ workspaceId }) => workspaceId)).toEqual([
    second.workspaceId,
  ]);
  const remote = {
    results: [
      {
        id,
        kind: "file" as const,
        title: "Shared record",
        timestamp: 1,
        workspaceId: second.workspaceId,
      },
    ],
    groups: [{ workspaceId: second.workspaceId, count: 1 }],
    mailIncomplete: false,
  };
  expect(
    mergeWorkspaceResults(query, remote, 0, "title").results.map(
      ({ title }) => title,
    ),
  ).toEqual(["Private record", "Shared record"]);

  const narrowed = workspaceQuery(
    [],
    soup,
    { ...filters, workspaceIds: [first.workspaceId] },
    false,
  );
  expect(narrowed.fallbacks).toEqual([]);
  expect(
    mergeWorkspaceResults(narrowed, remote, 0, "title").results.map(
      ({ title }) => title,
    ),
  ).toEqual(["Private record"]);

  const removed = workspaceQuery(
    [],
    {
      ...soup,
      workspaceSync: {
        ...indexes,
        [second.workspaceId]: {
          source: second,
          status: "access-lost",
          snapshot: null,
          progress: 0,
        },
      },
    },
    filters,
    false,
  );
  expect(
    mergeWorkspaceResults(removed, remote, 0, "title").results.map(
      ({ title }) => title,
    ),
  ).toEqual(["Private record"]);
  expect(indexes[first.workspaceId]?.progress).toBe(7);

  const mixed = workspaceQuery(
    [],
    soup,
    { ...filters, type: "all", types: ["files", "mail"] },
    true,
  );
  expect(mixed.fallbacks).toMatchObject([
    {
      workspaceId: second.workspaceId,
      filters: { type: "items", types: ["files", "mail"] },
    },
    { workspaceId: null, filters: { type: "mail" } },
  ]);

  for (const scope of [
    { workspaceIds: [first.workspaceId, second.workspaceId] },
    { workspaceTags: [{ workspaceId: second.workspaceId, id }] },
    { workspaceRelated: { workspaceId: second.workspaceId, id } },
  ]) {
    const inaccessible = workspaceQuery(
      [],
      {
        ...soup,
        workspaceSync: {
          ...indexes,
          [second.workspaceId]: {
            ...indexes[second.workspaceId]!,
            status: "checking-access",
          },
        },
      },
      { ...filters, ...scope },
      true,
    );
    expect(
      mergeWorkspaceResults(inaccessible, remote, 0, "title"),
    ).toMatchObject({
      results: [],
      groups: [],
      total: 0,
      unavailable: true,
    });
  }
});
