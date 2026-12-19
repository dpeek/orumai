import { expect, it } from "@effect/vitest";
import type { ItemSource, WorkspaceItemSync } from "./item-sync-contract.ts";
import { routeItems } from "./signed-in-route.ts";
import * as Soup from "./soup.ts";

it("keeps route snapshots tied to the workspace and access revision", () => {
  const personal = {
    workspaceId: crypto.randomUUID(),
    accessRevision: "a".repeat(32),
    initial: true,
  };
  const shared = {
    workspaceId: crypto.randomUUID(),
    accessRevision: "b".repeat(32),
    initial: false,
  };
  const id = crypto.randomUUID();
  const synced = (source: ItemSource, title: string): WorkspaceItemSync => ({
    source,
    status: "ready",
    progress: 1,
    snapshot: {
      source,
      version: 1,
      items: [{ id, kind: "link", title, tagIds: [], updatedAt: 1 }],
      relations: [],
    },
  });
  const personalSync = synced(personal, "https://example.test/personal");
  const sharedSync = synced(shared, "https://example.test/shared");
  const soup = {
    ...Soup.initial,
    sources: [personal, shared],
    workspaceSync: {
      [personal.workspaceId]: personalSync,
      [shared.workspaceId]: sharedSync,
    },
  };
  expect(routeItems(soup).index).toBe(personalSync.snapshot);
  expect(routeItems(soup, shared).index).toBe(sharedSync.snapshot);
  const retired = Soup.receive(soup, {
    sources: [personal, { ...shared, accessRevision: "c".repeat(32) }],
  });
  expect(routeItems(retired, shared)).toMatchObject({
    index: null,
    readable: false,
  });
  expect(routeItems(retired).index).toBe(personalSync.snapshot);
});
