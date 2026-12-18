import { expect, it } from "@effect/vitest";
import { Schema } from "effect";
import { vi } from "vitest";
import { taskViewDefinition } from "./saved-views-contract.ts";
import { TaskView } from "./task-views-contract.ts";
import {
  changed,
  find,
  initial,
  Message,
  options,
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
const savedView = (view: TaskView, revision: string, updatedAt: number) => ({
  id: view.id,
  name: view.name,
  createdAt: view.createdAt,
  updatedAt,
  revision,
  definition: taskViewDefinition(view),
});
const snapshot = (view: TaskView, revision: string, updatedAt = 1) =>
  Message.Synced({ views: [savedView(view, revision, updatedAt)] });
const selected = (model: Model) => {
  const view = find(model, id);
  return (
    view && {
      id: view.id,
      name: view.name,
      createdAt: view.createdAt,
      ...options(view),
    }
  );
};
const savedRevision = crypto.randomUUID();
const base = snapshot(original, revision);
const pending = () =>
  step(
    step(initial, base).model,
    Message.Save({
      id,
      revision,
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
      view: savedView(saved, savedRevision, 2),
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
  expect(selected(step(initial, snapshot(decoded, revision)).model)).toEqual(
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
  expect(selected(replay.model)).toEqual(saved);
  const reset = step(replay.model, snapshot(original, crypto.randomUUID(), 3));
  expect(selected(reset.model)).toEqual(original);
  expect(reset.commands ?? []).toHaveLength(0);
});

it("accepts matching sync before the write response without another request", () => {
  const during = step(pending(), snapshot(saved, savedRevision, 2));
  expect(selected(during.model)).toEqual(original);
  const done = wrote(during.model);
  expect(selected(done.model)).toEqual(saved);
  expect(done.commands ?? []).toHaveLength(0);
});

it("keeps a newer catalog revision when the successful write reply arrives late", () => {
  const latest = { ...original, name: "Renamed" };
  const during = step(pending(), snapshot(latest, crypto.randomUUID(), 3));
  expect(selected(during.model)).toEqual(original);
  const done = wrote(during.model);
  expect(selected(done.model)).toEqual(latest);
  expect(done.commands ?? []).toHaveLength(0);
});

it("rejects a fallback response that began before the successful save", () => {
  const during = step(pending(), Message.Load()).model;
  const done = wrote(during);
  expect(done.model.load).not.toBe(during.load);
  const stale = step(
    done.model,
    Message.Loaded({
      request: during.load!,
      views: [savedView(original, revision, 1)],
    }),
  );
  expect(selected(stale.model)).toEqual(saved);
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
