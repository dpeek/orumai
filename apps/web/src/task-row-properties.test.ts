import { it } from "@effect/vitest";
import { ActionMenu as DropdownMenu, Combobox } from "@orumai/ui";
import { Effect } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { vi } from "vitest";
import type { ItemSource } from "./item-sync-contract.ts";
import { listScreen, TaskBrowse } from "./task-browse-view.ts";
import type { TaskListWorkspace } from "./task-list-workspaces.ts";
import { initPicker, pickerId } from "./task-properties.ts";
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

const workspace = (
  source: ItemSource,
  tasks: Tasks.Model = Tasks.initial,
): TaskListWorkspace => ({
  id: source.workspaceId,
  initial: false,
  name: source.workspaceId,
  source,
  tasks: { ...tasks, source },
  tags: [tag],
  index: null,
});
const scene = (workspaces: readonly TaskListWorkspace[]) =>
  HtmlScene.make(TaskBrowse, {
    screen: listScreen(Tasks.initial, {
      label: "All tasks",
      rows: workspaces.map((workspace) => ({ workspace, task })),
      scope: { workspaces: [...workspaces], loading: false, unavailable: [] },
      selection:
        workspaces.length > 1
          ? { workspaceId: workspaces[1]!.id, id: task.id }
          : null,
      owner: null,
      ownerEmail: "me@example.test",
      loading: false,
      embedded: false,
      emptyTitle: null,
      canClear: false,
      staleRelationships: false,
    }),
  });
const childKey = (field: "status" | "tagIds", source: ItemSource) =>
  `${pickerId({ field, id: task.id, surface: "row" })}-${source.workspaceId}/${source.accessRevision}`;

it.effect(
  "shows static task properties and identifies the owner in a read-only workspace",
  () =>
    Effect.gen(function* () {
      const s = yield* scene([workspace({ ...source, writable: false })]);
      for (const value of ["In review", "Urgent", "Workspace owner", "Release"])
        s.expect(Locator.text(value)).toExist();
      s.expect(HtmlLocator.role("button")).toBeAbsent();
    }),
);

it.effect(
  "binds identical task IDs to their own selection and access revision",
  () =>
    Effect.gen(function* () {
      const other = {
        ...source,
        workspaceId: crypto.randomUUID(),
        accessRevision: "b".repeat(32),
      };
      const s = yield* scene([workspace(source), workspace(other)]);
      const target = { id: task.id, field: "status", surface: "row" } as const;
      s.expect(Locator.attr("data-task-id", `${other.workspaceId}/${task.id}`))
        .toHaveAttributes({ "aria-current": "page" })
        .childEmit(DropdownMenu, childKey("status", other), {
          _tag: "Picked",
          action: "completed",
        })
        .emitted({
          _tag: "Interacted",
          source: other,
          message: Tasks.Message.PickedPropertyOption({
            target,
            value: "completed",
          }),
        });
    }),
);

it.effect(
  "projects the open tag picker and emits queries for the matching workspace",
  () =>
    Effect.gen(function* () {
      const other = { ...source, workspaceId: crypto.randomUUID() };
      const target = { id: task.id, field: "tagIds", surface: "row" } as const;
      const workspaces = [
        workspace(source),
        workspace(other, { ...Tasks.initial, picker: initPicker(target) }),
      ];
      const s = yield* scene(workspaces);
      s.childEmit(Combobox, childKey("tagIds", other), {
        _tag: "Queried",
        query: "Release",
      }).emitted({
        _tag: "Interacted",
        source: other,
        message: Tasks.Message.QueriedTagPicker({ target, query: "Release" }),
      });
    }),
);
