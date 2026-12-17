import { expect, it } from "@effect/vitest";
import { Schema } from "effect";
import { CustomElement } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import { Scene } from "foldkit/test";
import { vi } from "vitest";
import type { ItemSource } from "./item-sync-contract.ts";
import { initPicker } from "./task-properties.ts";
import { sharedRowProperty } from "./task-row-properties.ts";
import type { Task } from "./tasks-contract.ts";
import * as Tasks from "./tasks.ts";

vi.mock(
  import.meta.resolve("@stylexjs/stylex", import.meta.resolve("@orumai/ui")),
  () => ({
    create: (styles: unknown) => styles,
    defineVars: (tokens: unknown) => tokens,
    createTheme: () => ({}),
    defineMarker: () => ({}),
    defaultMarker: () => ({}),
    keyframes: () => "pulse",
    props: () => ({ className: "test" }),
    when: { ancestor: (selector: string) => selector },
  }),
);

const source: ItemSource = {
  workspaceId: crypto.randomUUID(),
  accessRevision: "a".repeat(32),
  initial: false,
  writable: true,
};
const tag = { id: crypto.randomUUID(), name: "Release" };
const task: Task = {
  id: crypto.randomUUID(),
  revision: crypto.randomUUID(),
  title: "Review",
  description: "",
  status: "in-review",
  priority: "urgent",
  dueOn: null,
  tagIds: [tag.id],
  author: "owner",
  assignee: "owner",
  createdAt: 0,
  updatedAt: 0,
  latestRun: null,
};
const fields = ["status", "priority", "assignee", "tagIds"] as const;
type Action = { workspaceId: string; message: Tasks.Message };
type RowModel = Tasks.Model & { source: ItemSource };
const rowModel = (source: ItemSource): RowModel => ({
  ...Tasks.initial,
  source,
});
const rows = {
  update: (model: RowModel[], outMessage: Action) => ({ model, outMessage }),
  view: (models: RowModel[], h: HtmlBuilder<Action>) =>
    h.div(
      [],
      models.flatMap((model) =>
        fields.map((field) =>
          sharedRowProperty(
            model,
            task,
            field,
            [tag],
            { owner: null, ownerEmail: "me@example.test" },
            h,
            (message) => ({ workspaceId: model.source.workspaceId, message }),
          ),
        ),
      ),
    ),
};

it("shows static task properties and identifies the owner in a read-only workspace", () => {
  Scene.scene(
    rows,
    Scene.given([rowModel({ ...source, writable: false })]),
    Scene.expect(Scene.text("In review")).toExist(),
    Scene.expect(Scene.text("Urgent")).toExist(),
    Scene.expect(Scene.text("Workspace owner")).toExist(),
    Scene.expect(Scene.text("Release")).toExist(),
    Scene.expect(Scene.selector("orumai-action-menu")).toBeAbsent(),
    Scene.expect(Scene.selector("orumai-combobox")).toBeAbsent(),
  );
});

it("keeps identical task IDs in different workspaces independently editable", () => {
  const other = { ...source, workspaceId: crypto.randomUUID() };
  const menu = CustomElement.define({
    tag: "orumai-action-menu",
    properties: {},
    events: {
      picked: Schema.TaggedStruct("Picked", { action: Schema.String }),
    },
  });
  const menus = Scene.all.selector(menu.tag);
  const secondStatus = Scene.nth(menus, 3);
  const status = (workspaceId: string) =>
    `task-row-status-${task.id}-${workspaceId}`;
  Scene.scene(
    rows,
    Scene.given([rowModel(source), rowModel(other)]),
    Scene.expect(Scene.first(menus)).toHaveAttr(
      "menuId",
      status(source.workspaceId),
    ),
    Scene.expect(secondStatus).toHaveAttr("menuId", status(other.workspaceId)),
    Scene.CustomElement.emit(menu, secondStatus, "picked", {
      _tag: "Picked",
      action: "completed",
    }),
    Scene.expectOutMessage({
      workspaceId: other.workspaceId,
      message: Tasks.Message.PickedPropertyOption({
        target: { id: task.id, field: "status", surface: "row" },
        value: "completed",
      }),
    }),
  );
});

it("opens the tag picker only for the matching workspace", () => {
  const other = { ...source, workspaceId: crypto.randomUUID() };
  const picker = initPicker({ id: task.id, field: "tagIds", surface: "row" });
  Scene.scene(
    rows,
    Scene.given([rowModel(source), { ...rowModel(other), picker }]),
    (simulation: Scene.SceneSimulation<RowModel[], Action, Action>) => {
      const configs = Scene.findAll(simulation.html, "orumai-combobox").map(
        (node) => node.data?.props?.config,
      );
      expect(configs).toMatchObject([
        { id: `task-row-tagIds-${task.id}-${source.workspaceId}`, open: false },
        { id: `task-row-tagIds-${task.id}-${other.workspaceId}`, open: true },
      ]);
      return simulation;
    },
  );
});
