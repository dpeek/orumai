import { expect, it } from "@effect/vitest";
import { CommandMenu, Dialog } from "@orumai/ui";
import { vi } from "vitest";
import type { IndexedItem, ItemIndex } from "./item-sync-contract.ts";
import { searchLimit } from "./search-contract.ts";
import {
  choices,
  initial,
  Message,
  selectedTitle,
  toDialog,
  toPicker,
  update,
} from "./relation-filter.ts";

vi.mock("@orumai/ui", async () => {
  const Dialog = await import("../../../packages/ui/src/dialog-state.ts");
  const { Combobox } = await import(
    import.meta.resolve("@foldkit/ui", import.meta.resolve("@orumai/ui"))
  );
  return { Dialog, CommandMenu: Combobox };
});

const item = (
  kind: IndexedItem["kind"],
  title: string,
  updatedAt: number,
): IndexedItem => ({
  id: crypto.randomUUID(),
  kind,
  title,
  updatedAt,
  tagIds: [],
});
const task = item("task", "Send launch brief", 2);
const file = item("file", "Launch brief.pdf", 1);
const view = item("view", "Launch plans", 3);
const project = item("project", "Launch", 1);
const index: ItemIndex = {
  version: 1,
  items: [task, file, view],
  relations: [],
};
const opened = () =>
  update(initial, Message.Open({ relationType: null })).model;
const input = toPicker(
  CommandMenu.Message.UpdatedInputValue({ value: "BRIEF  launch" }),
);
const pick = (item: IndexedItem) =>
  toPicker(
    CommandMenu.Message.SelectedItem({
      item: item.id,
      displayText: item.title,
      wasSelected: false,
    }),
  );

it("offers recent tasks, files and views and filters by title from the current local index", () => {
  expect(choices(null, "")).toEqual([]);
  expect(choices(index, "").map((row) => row.kind)).toEqual([
    "view",
    "task",
    "file",
  ]);
  const typed = update(opened(), input);
  expect(
    choices(index, typed.model.picker.inputValue).map((row) => row.id),
  ).toEqual([task.id, file.id]);
  expect(
    choices({ ...index, items: [view] }, typed.model.picker.inputValue),
  ).toEqual([]);
});

it("limits the results after selecting the correct target kind for each relationship", () => {
  const crowded = {
    ...index,
    items: [
      ...Array.from({ length: searchLimit }, (_, i) =>
        item("file", `Launch ${i}`, i + 5),
      ),
      ...index.items,
      project,
    ],
  };
  for (const relation of [
    "dependsOn",
    "blocks",
    "downstreamOf",
    "upstreamOf",
  ] as const) {
    expect(choices(crowded, "launch", relation).map((row) => row.id)).toEqual([
      task.id,
    ]);
  }
  expect(choices(crowded, "launch", "belongsTo").map((row) => row.id)).toEqual([
    project.id,
  ]);
  expect(choices(crowded, "brief", "belongsTo")).toEqual([]);
});

it("applies the selected relationship only when a target is picked, and resets a canceled draft", () => {
  const openedTask = update(
    initial,
    Message.Open({ relationType: "dependsOn" }),
  ).model;
  expect(openedTask.relationType).toBe("dependsOn");
  const changed = update(
    update(openedTask, input).model,
    Message.ChangedRelation({ relationType: "belongsTo" }),
  );
  expect(changed.outMessage).toBeUndefined();
  expect(changed.model.picker.inputValue).toBe("");
  expect(update(changed.model, pick(project)).outMessage).toEqual({
    _tag: "Selected",
    id: project.id,
    relationType: "belongsTo",
  });
  const canceled = update(
    changed.model,
    toDialog(Dialog.Message.RequestedClose()),
  );
  const reopened = update(
    canceled.model,
    Message.Open({ relationType: "blocks" }),
  ).model;
  expect(update(reopened, pick(task)).outMessage).toEqual({
    _tag: "Selected",
    id: task.id,
    relationType: "blocks",
  });
  const related = update(
    reopened,
    Message.ChangedRelation({ relationType: null }),
  ).model;
  expect(update(related, pick(file)).outMessage).toStrictEqual({
    _tag: "Selected",
    id: file.id,
  });
  expect(update(canceled.model, Message.Clear()).outMessage).toStrictEqual({
    _tag: "Selected",
    id: null,
  });
});

it("returns the ID, closes the dialog and starts fresh when choosing a different source", () => {
  const typed = update(opened(), input).model;
  const selected = update(typed, pick(task));
  expect(selected.outMessage).toEqual({ _tag: "Selected", id: task.id });
  expect(selected.model.dialog.isOpen).toBe(false);
  expect(update(selected.model, pick(file)).outMessage).toBeUndefined();
  const reopened = update(
    selected.model,
    Message.Open({ relationType: null }),
  ).model;
  expect(reopened.picker.inputValue).toBe("");
  expect(update(reopened, pick(view)).outMessage).toEqual({
    _tag: "Selected",
    id: view.id,
  });
});

it("cancels without changing the filter and restores trigger focus when clearing", () => {
  const canceled = update(opened(), toDialog(Dialog.Message.RequestedClose()));
  expect(canceled.model.dialog.isOpen).toBe(false);
  expect(canceled.outMessage).toBeUndefined();
  const cleared = update(canceled.model, Message.Clear());
  expect(cleared.outMessage).toEqual({ _tag: "Selected", id: null });
  expect(cleared.commands).toHaveLength(1);
});

it("uses the latest title without falling back to the old one after removal", () => {
  expect(selectedTitle(null, false, file.id)).toBe("Loading…");
  expect(selectedTitle(null, true, file.id)).toBe("Unavailable item");
  expect(selectedTitle(index, false, file.id)).toBe(file.title);
  const renamed = { ...index, items: [{ ...file, title: "New name" }] };
  expect(selectedTitle(renamed, false, file.id)).toBe("New name");
  expect(selectedTitle({ ...index, items: [] }, false, file.id)).toBe(
    "Unavailable item",
  );
});
