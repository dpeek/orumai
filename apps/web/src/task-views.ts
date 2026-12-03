import { Dialog, ItemActionMenu } from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import { Command, Render, Update } from "foldkit";
import { defineMessageUnion } from "foldkit/message";
import { ItemId } from "./items-contract.ts";
import { Action, Notification } from "./notifications.ts";
import { TaskTitle } from "./tasks-contract.ts";
import {
  TaskView,
  TaskViewOptions,
  TaskViews,
  TaskViewUndo,
  TaskViewWrite,
  taskViewsApi,
} from "./task-views-contract.ts";

export const creationErrorKey = "task-view-create";
export const notificationKey = (id: string) => `task-view-${id}`;

const Surface = Schema.Literals(["sidebar", "sheet"]);
export type Surface = typeof Surface.Type;
export const createTaskViewId = (surface: Surface) =>
  `create-task-view-${surface}`;
export const menu = ItemActionMenu.create<"edit" | "delete">();
const Rename = Schema.Struct({
  id: ItemId,
  name: Schema.String,
  error: Schema.NullOr(Schema.String),
});
export const Model = Schema.Struct({
  views: Schema.NullOr(TaskViews),
  load: Schema.NullOr(Schema.String),
  loadError: Schema.Boolean,
  writes: Schema.Record(
    ItemId,
    Schema.Struct({
      request: Schema.String,
      input: TaskViewWrite,
    }),
  ),
  menus: Schema.Struct({
    sidebar: ItemActionMenu.Model,
    sheet: ItemActionMenu.Model,
  }),
  dialog: Dialog.Model,
  rename: Schema.NullOr(Rename),
});
export type Model = typeof Model.Type;
export const initial: Model = {
  views: null,
  load: null,
  loadError: false,
  writes: {},
  menus: {
    sidebar: ItemActionMenu.init("task-view-sidebar-actions"),
    sheet: ItemActionMenu.init("task-view-sheet-actions"),
  },
  dialog: Dialog.init({ id: "rename-task-view" }),
  rename: null,
};
export const find = (model: Model, id: string | null) =>
  model.views?.find((view) => view.id === id);

const sameFilterValues = <Value>(
  left: readonly Value[],
  right: readonly Value[],
) =>
  left.length === right.length && left.every((value) => right.includes(value));

export const changed = (
  view: TaskView,
  { filters, sort }: typeof TaskViewOptions.Type,
) =>
  view.sort !== sort ||
  !sameFilterValues(view.filters.statuses, filters.statuses) ||
  !sameFilterValues(view.filters.priorities, filters.priorities) ||
  !sameFilterValues(view.filters.assignees, filters.assignees) ||
  !sameFilterValues(view.filters.tagIds, filters.tagIds);

export const Message = defineMessageUnion({
  Load: {},
  Loaded: { request: Schema.String, views: Schema.NullOr(TaskViews) },
  Create: {},
  Save: { id: ItemId, ...TaskViewOptions.fields },
  Restore: TaskViewUndo.fields,
  Wrote: { request: Schema.String, id: ItemId, view: Schema.NullOr(TaskView) },
  SessionExpired: { request: Schema.String },
  GotMenu: { surface: Surface, message: ItemActionMenu.Message },
  GotDialog: { message: Dialog.Message },
  ChangedName: { name: Schema.String },
  SubmittedName: {},
  Focused: {},
});
export type Message = typeof Message.Type;
export const OutMessage = defineMessageUnion({
  Created: { id: ItemId },
  Deleted: TaskViewUndo.fields,
  Notify: { notification: Notification },
  DismissNotification: { key: Schema.String },
  SessionExpired: {},
});
export type OutMessage = typeof OutMessage.Type;

const Load = Command.define("LoadTaskViews", {
  args: { request: Schema.String },
  messages: [Message.Loaded, Message.SessionExpired],
  execute: ({ request }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(taskViewsApi, { signal, cache: "no-store" });
      if (response.status === 401) return Message.SessionExpired({ request });
      if (!response.ok) throw new Error("Task view list request failed");
      return Message.Loaded({
        request,
        views: Schema.decodeUnknownSync(TaskViews)(await response.json()),
      });
    }).pipe(
      Effect.orElseSucceed(() => Message.Loaded({ request, views: null })),
    ),
});
const Write = Command.define("WriteTaskView", {
  args: { request: Schema.String, input: TaskViewWrite },
  messages: [Message.Wrote, Message.SessionExpired],
  execute: ({ request, input }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(taskViewsApi, {
        method: "POST",
        signal,
        headers: {
          "content-type": "application/json",
          "x-effect-auth-csrf": "1",
        },
        body: JSON.stringify(input),
      });
      if (response.status === 401) return Message.SessionExpired({ request });
      if (!response.ok) throw new Error("Task view write failed");
      return Message.Wrote({
        request,
        id: input.id,
        view: Schema.decodeUnknownSync(TaskView)(await response.json()),
      });
    }).pipe(
      Effect.orElseSucceed(() =>
        Message.Wrote({ request, id: input.id, view: null }),
      ),
    ),
});

const RecoverFocus = Command.define("RecoverTaskViewFocus", {
  args: { id: Schema.NullOr(ItemId) },
  messages: [Message.Focused],
  execute: ({ id }) =>
    Effect.gen(function* () {
      yield* Render.afterCommit;
      if (document.activeElement === document.body) {
        const surface = document.querySelector("dialog#task-views[open]")
          ? "sheet"
          : "sidebar";
        const target = id
          ? document.getElementById(
              ItemActionMenu.triggerId(initial.menus[surface].id, id),
            )
          : document.getElementById(createTaskViewId(surface));
        target?.focus();
      }
      return Message.Focused();
    }),
});

const write = (model: Model, input: TaskViewWrite): Result => {
  if (model.writes[input.id]) return { model };
  const request = crypto.randomUUID();
  return {
    model: {
      ...model,
      writes: { ...model.writes, [input.id]: { request, input } },
    },
    commands: [Write({ request, input })],
  };
};

export const isCreating = (model: Model) =>
  Object.values(model.writes).some(({ input }) => input._tag === "Create");

const toDialog = (message: typeof Dialog.Message.Type) =>
  Message.GotDialog({ message });
const foldDialog = Update.foldChild({
  update: Dialog.update,
  read: (model: Model) => Option.some(model.dialog),
  write: (model, dialog) => ({ ...model, dialog }),
  toParentMessage: toDialog,
  foldOutMessage: () => (model) => ({ model }),
});
type Result = Update.ReturnWithOutMessage<Model, Message, OutMessage>;

export const update = (model: Model, message: Message): Result =>
  Message.match(message, {
    Load: () => {
      if (model.load || model.views) return { model };
      const request = crypto.randomUUID();
      return {
        model: { ...model, load: request, loadError: false },
        commands: [Load({ request })],
      };
    },
    Loaded: ({ request, views }) =>
      model.load === request
        ? { model: { ...model, views, load: null, loadError: views === null } }
        : { model },
    Create: () =>
      model.views && !isCreating(model)
        ? write(model, { _tag: "Create", id: crypto.randomUUID() })
        : { model },
    Save: ({ id, filters, sort }) =>
      find(model, id)
        ? write(model, { _tag: "Save", id, filters, sort })
        : { model },
    Restore: ({ id, receipt }) =>
      write(model, { _tag: "Restore", id, receipt }),
    SessionExpired: ({ request }) =>
      model.load === request ||
      Object.values(model.writes).some((entry) => entry.request === request)
        ? { model, outMessage: OutMessage.SessionExpired() }
        : { model },
    GotMenu: ({ surface, message }) => {
      const result = menu.update(model.menus[surface], message);
      const { outMessage } = result;
      const next = {
        ...model,
        menus: { ...model.menus, [surface]: result.model },
      };
      const commands = Command.mapMessages(result.commands ?? [], (message) =>
        Message.GotMenu({ surface, message }),
      );
      const view = outMessage && find(model, outMessage.key);
      if (!outMessage || !view || model.writes[view.id] || model.rename)
        return { model: next, commands };
      const action: Result =
        outMessage.action === "edit"
          ? foldDialog(
              {
                ...next,
                rename: { id: view.id, name: view.name, error: null },
              },
              Dialog.Message.RequestedOpen(),
            )
          : write(next, {
              _tag: "Delete",
              id: view.id,
              receipt: crypto.randomUUID(),
            });
      return { ...action, commands: [...commands, ...(action.commands ?? [])] };
    },
    GotDialog: ({ message }) => {
      if (
        message._tag === "RequestedClose" &&
        model.rename &&
        model.writes[model.rename.id]
      )
        return { model };
      const result = foldDialog(model, message);
      return message._tag === "CompletedCloseDialog" ||
        message._tag === "Unmounted"
        ? { ...result, model: { ...result.model, rename: null } }
        : result;
    },
    ChangedName: ({ name }) => ({
      model: model.rename
        ? { ...model, rename: { ...model.rename, name, error: null } }
        : model,
    }),
    SubmittedName: () => {
      const rename = model.rename;
      if (!rename || !model.dialog.isOpen) return { model };
      const name = rename.name.trim();
      if (!Schema.is(TaskTitle)(name))
        return {
          model: {
            ...model,
            rename: { ...rename, error: "Enter a view name." },
          },
        };
      if (name === find(model, rename.id)?.name)
        return foldDialog(model, Dialog.Message.RequestedClose());
      return write(model, { _tag: "Rename", id: rename.id, name });
    },
    Wrote: ({ request, id, view }) => {
      const operation = model.writes[id];
      if (operation?.request !== request) return { model };
      const writes = { ...model.writes };
      delete writes[id];
      const next = { ...model, writes };
      const input = operation.input;
      if (!view) {
        if (input._tag === "Rename" && next.rename?.id === id)
          return {
            model: {
              ...next,
              rename: {
                ...next.rename,
                error: "Could not rename the view. Try again.",
              },
            },
          };
        return {
          model: next,
          outMessage: OutMessage.Notify({
            notification: {
              key:
                input._tag === "Create"
                  ? creationErrorKey
                  : notificationKey(id),
              variant: "Error",
              title: {
                Create: "Could not create the view.",
                Rename: "Could not rename the view.",
                Save: "Could not save the view.",
                Delete: "Could not delete the view.",
                Restore: "Could not restore the view.",
              }[input._tag],
              ...(input._tag === "Restore"
                ? {
                    action: Action.RestoreTaskView({
                      id,
                      receipt: input.receipt,
                    }),
                    durationMs: 8000,
                  }
                : {}),
            },
          }),
        };
      }
      const previous = model.views ?? [];
      const views = previous.filter((entry) => entry.id !== id);
      if (input._tag !== "Delete") views.push(view);
      views.sort(
        (left, right) =>
          left.createdAt - right.createdAt || left.id.localeCompare(right.id),
      );
      const updated = { ...next, views };
      switch (input._tag) {
        case "Create":
          return { model: updated, outMessage: OutMessage.Created({ id }) };
        case "Rename":
          return updated.rename?.id === id
            ? foldDialog(updated, Dialog.Message.RequestedClose())
            : { model: updated };
        case "Delete": {
          const index = previous.findIndex((entry) => entry.id === id);
          return {
            model: updated,
            commands: [
              RecoverFocus({ id: (views[index] ?? views.at(-1))?.id ?? null }),
            ],
            outMessage: OutMessage.Deleted({ id, receipt: input.receipt }),
          };
        }
        case "Save":
        case "Restore":
          return {
            model: updated,
            outMessage: OutMessage.DismissNotification({
              key: notificationKey(id),
            }),
          };
      }
    },
    Focused: () => ({ model }),
  });
