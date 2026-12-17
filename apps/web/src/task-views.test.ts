import { expect, it } from "@effect/vitest";
import { Schema } from "effect";
import { vi } from "vitest";
import { taskViewDefinition } from "./saved-views-contract.ts";
import { taskViewSnapshot } from "./saved-view-selection.ts";
import { TaskView } from "./task-views-contract.ts";
import {
  changed,
  find,
  initial,
  Message,
  type Model,
  update,
} from "./task-views.ts";
import { emptyFilters } from "./tasks-filters.ts";

vi.mock("@orumai/ui", async () => {
  const Dialog = await import("../../../packages/ui/src/dialog-state.ts");
  const menu =
    await import("../../../packages/ui/src/item-action-menu-state.ts");
  return {
    Dialog,
    ItemActionMenu: {
      ...menu,
      create: () => ({ update: menu.createUpdate() }),
    },
  };
});

const id = crypto.randomUUID();
const revision = crypto.randomUUID();
const original: TaskView = {
  id,
  name: "Plan",
  createdAt: 1,
  sort: "due",
  filters: emptyFilters,
};
const saved = {
  ...original,
  filters: { ...emptyFilters, relatedTo: crypto.randomUUID() },
};
const step = (model: Model, message: Message) =>
  update(model, { message, accountId: "owner", viewId: id });
const snapshot = (view: TaskView, revision: string) =>
  Message.Synced(
    taskViewSnapshot({
      version: 2,
      relations: [],
      items: [
        {
          kind: "view",
          id,
          title: view.name,
          updatedAt: 2,
          tagIds: [],
          view: {
            id,
            name: view.name,
            revision,
            createdAt: view.createdAt,
            updatedAt: 2,
            definition: taskViewDefinition(view),
          },
        },
      ],
    }),
  );
const base = snapshot(original, revision);
const pending = () =>
  step(
    step(initial, base).model,
    Message.Save({
      id,
      filters: saved.filters,
      sort: saved.sort,
    }),
  ).model;
const wrote = (model: Model) =>
  step(
    model,
    Message.Wrote({
      id,
      request: model.writes[id]!.request,
      view: saved,
    }),
  );

it("retains workspace filters on sync and compares tag selections independently of order", () => {
  const team = crypto.randomUUID();
  const other = crypto.randomUUID();
  const tagId = crypto.randomUUID();
  const tags = [
    { workspaceId: team, id: tagId },
    { workspaceId: other, id: tagId },
  ];
  const scoped = {
    ...saved,
    filters: {
      ...saved.filters,
      workspaceTags: tags,
      relatedWorkspaceId: team,
    },
  };
  const decoded = Schema.decodeUnknownSync(TaskView)(scoped);
  expect(find(step(initial, snapshot(decoded, revision)).model, id)).toEqual(
    scoped,
  );
  expect(
    changed(scoped, {
      ...scoped,
      filters: { ...scoped.filters, workspaceTags: [...tags].reverse() },
    }),
  ).toBe(false);
  expect(
    changed(scoped, {
      ...scoped,
      filters: {
        ...scoped.filters,
        workspaceTags: [
          { workspaceId: team, id: tagId },
          { workspaceId: crypto.randomUUID(), id: tagId },
        ],
      },
    }),
  ).toBe(true);
  expect(
    changed(scoped, {
      ...scoped,
      filters: { ...scoped.filters, relatedWorkspaceId: other },
    }),
  ).toBe(true);
});

it("preserves a local save on replay but adopts a newer revision that restored the old relationship filter", () => {
  const acknowledged = wrote(pending());
  const replay = step(acknowledged.model, base);
  expect(find(replay.model, id)).toEqual(saved);
  const reset = step(replay.model, snapshot(original, crypto.randomUUID()));
  expect(find(reset.model, id)).toEqual(original);
  expect(reset.commands ?? []).toHaveLength(0);
});

it("accepts matching sync before the write response without another request", () => {
  const during = step(pending(), snapshot(saved, crypto.randomUUID()));
  expect(find(during.model, id)).toEqual(original);
  const done = wrote(during.model);
  expect(find(done.model, id)).toEqual(saved);
  expect(done.commands ?? []).toHaveLength(0);
});

it("confirms an overlapping reset once and ignores the response if another sync wins", () => {
  const during = step(pending(), snapshot(original, crypto.randomUUID()));
  const confirmation = wrote(during.model);
  expect(confirmation.commands).toHaveLength(1);
  const loaded = Message.Loaded({
    request: confirmation.model.load!,
    views: [original],
  });
  expect(find(step(confirmation.model, loaded).model, id)).toEqual(original);
  const latest = { ...saved, name: "Renamed" };
  const newer = step(confirmation.model, snapshot(latest, crypto.randomUUID()));
  expect(find(step(newer.model, loaded).model, id)).toEqual(latest);
});

it("rejects a fallback response that began before the successful save", () => {
  const during = step(pending(), Message.Load()).model;
  const done = wrote(during);
  expect(done.model.load).not.toBe(during.load);
  const stale = step(
    done.model,
    Message.Loaded({ request: during.load!, views: [original] }),
  );
  expect(find(stale.model, id)).toEqual(saved);
});

it("tracks direction and readiness changes for a saved relationship target", () => {
  const directional: TaskView = {
    ...saved,
    filters: { ...saved.filters, relationType: "blocks" },
  };
  expect(changed(saved, directional)).toBe(true);
  expect(
    changed(directional, {
      ...directional,
      filters: { ...directional.filters, relationType: "dependsOn" },
    }),
  ).toBe(true);
  expect(
    changed(directional, {
      ...directional,
      filters: { ...directional.filters, dependencyState: "ready" },
    }),
  ).toBe(true);
  expect(changed(directional, directional)).toBe(false);
});
