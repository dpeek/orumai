import { Dialog, ItemActionMenu } from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import * as Command from "./route-command.ts";
import * as Render from "./route-dom.ts";
import * as Update from "./route-update.ts";
import { UiSchema as MessageSchema } from "effect/ui";
import { ItemId } from "./items-contract.ts";
import { Action, Notification } from "./notifications.ts";
import { readViews, SavedViews, writeView } from "./saved-view-client.ts";
import {
  SavedView,
  type TaskSavedView,
  isTaskSavedView,
} from "./saved-views-contract.ts";
import {
  compareViews,
  reconcileViewChanges,
  recordViewChange,
  ViewChanges,
  viewsWithChanges,
} from "./saved-view-selection.ts";
import { TaskTitle } from "./tasks-contract.ts";
import {
  RevisionedTaskViewWrite,
  revisionedTaskViewsApi,
  TaskViewOptions,
  TaskViewUndo,
} from "./task-views-contract.ts";

export const creationErrorKey = "task-view-create";
export const notificationKey = (id: string) => `task-view-${id}`;

const Surface = Schema.Literals(["sidebar", "sheet"]);
export type Surface = typeof Surface.Type;
export const createTaskViewId = (surface: Surface) =>
  `create-task-view-${surface}`;
export const menu = ItemActionMenu.create<"edit" | "delete">();
const Rename = Schema.Struct({
  view: SavedView,
  name: Schema.String,
  error: Schema.NullOr(Schema.String),
});
export const Model = Schema.Struct({
  catalog: Schema.NullOr(SavedViews),
  changes: ViewChanges,
  load: Schema.NullOr(Schema.String),
  loadError: Schema.Boolean,
  writes: Schema.Record(
    ItemId,
    Schema.Struct({
      request: Schema.String,
      input: RevisionedTaskViewWrite,
      previous: Schema.NullOr(SavedView),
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
  catalog: null,
  changes: [],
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
export const views = (model: Model) => {
  const catalog = viewsWithChanges(model.catalog ?? [], model.changes);
  if (!Object.keys(model.writes).length) return catalog;
  return [
    ...catalog.filter(({ id }) => !model.writes[id]),
    ...Object.values(model.writes).flatMap(({ previous }) => previous ?? []),
  ].sort(compareViews);
};

export const find = (
  model: Model,
  id: string | null,
): TaskSavedView | undefined => {
  if (!id) return undefined;
  const view = views(model).find((view) => view.id === id);
  return view && isTaskSavedView(view) ? view : undefined;
};

export const options = ({
  definition,
}: TaskSavedView): typeof TaskViewOptions.Type => ({
  filters: definition.query.filters,
  sort: definition.sort,
});

const sameFilterValues = <Value>(
  left: readonly Value[],
  right: readonly Value[],
  same: (left: Value, right: Value) => boolean = (a, b) => a === b,
) =>
  left.length === right.length &&
  left.every((value) => right.some((other) => same(value, other)));

export const changed = (
  view: typeof TaskViewOptions.Type,
  { filters, sort }: typeof TaskViewOptions.Type,
) =>
  view.sort !== sort ||
  view.filters.relatedTo !== filters.relatedTo ||
  view.filters.relatedWorkspaceId !== filters.relatedWorkspaceId ||
  view.filters.relationType !== filters.relationType ||
  view.filters.dependencyState !== filters.dependencyState ||
  !sameFilterValues(view.filters.statuses, filters.statuses) ||
  !sameFilterValues(view.filters.priorities, filters.priorities) ||
  !sameFilterValues(view.filters.assignees, filters.assignees) ||
  !sameFilterValues(view.filters.tagIds, filters.tagIds) ||
  !sameFilterValues(
    view.filters.workspaceTags ?? [],
    filters.workspaceTags ?? [],
    (a, b) => a.id === b.id && a.workspaceId === b.workspaceId,
  );

export const Message = MessageSchema.TaggedEnum({
  Synced: { views: SavedViews },
  Load: {},
  Loaded: { request: Schema.String, views: Schema.NullOr(SavedViews) },
  Create: {},
  Save: { id: ItemId, revision: ItemId, ...TaskViewOptions.fields },
  Restore: TaskViewUndo.fields,
  Wrote: {
    request: Schema.String,
    id: ItemId,
    view: Schema.NullOr(SavedView),
    conflict: Schema.optionalKey(Schema.Boolean),
  },
  SessionExpired: { request: Schema.String },
  GotMenu: { surface: Surface, message: ItemActionMenu.Message },
  GotDialog: { message: Dialog.Message },
  ChangedName: { name: Schema.String },
  SubmittedName: {},
  Focused: {},
});
export type Message = typeof Message.Type;
export const OutMessage = MessageSchema.TaggedEnum({
  Created: { id: ItemId },
  Deleted: TaskViewUndo.fields,
  Notify: { notification: Notification },
  DismissNotification: { key: Schema.String },
  SessionExpired: {},
});
export type OutMessage = typeof OutMessage.Type;

const Load = Command.define("LoadTaskViews", {
  args: { request: Schema.String, accountId: Schema.String },
  messages: [Message.Loaded, Message.SessionExpired],
  execute: ({ request, accountId }) =>
    Effect.tryPromise(async (signal) => {
      const views = await readViews(revisionedTaskViewsApi, accountId, signal);
      return views === "session-expired"
        ? Message.SessionExpired({ request })
        : Message.Loaded({
            request,
            views: views?.filter(isTaskSavedView) ?? null,
          });
    }).pipe(
      Effect.orElseSucceed(() => Message.Loaded({ request, views: null })),
    ),
});
const Write = Command.define("WriteTaskView", {
  args: {
    request: Schema.String,
    input: RevisionedTaskViewWrite,
    accountId: Schema.String,
  },
  messages: [Message.Wrote, Message.SessionExpired],
  execute: ({ request, input, accountId }) =>
    Effect.tryPromise(async (signal) => {
      const result = await writeView(
        revisionedTaskViewsApi,
        accountId,
        input,
        signal,
      );
      if (result === "session-expired")
        return Message.SessionExpired({ request });
      return Message.Wrote({
        request,
        id: input.id,
        view:
          typeof result !== "string" && isTaskSavedView(result) ? result : null,
        ...(result === "conflict" && { conflict: true }),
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

const write = (
  model: Model,
  accountId: string,
  input: RevisionedTaskViewWrite,
): Result => {
  if (model.writes[input.id]) return { model };
  const request = crypto.randomUUID();
  return {
    model: {
      ...model,
      writes: {
        ...model.writes,
        [input.id]: { request, input, previous: find(model, input.id) ?? null },
      },
    },
    commands: [Write({ request, input, accountId })],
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

const load = (model: Model, accountId: string): Result => {
  if (model.load) return { model };
  const request = crypto.randomUUID();
  return {
    model: { ...model, load: request, loadError: false },
    commands: [Load({ request, accountId })],
  };
};

const receive = (model: Model, catalog: readonly SavedView[]): Model => ({
  ...model,
  catalog,
  changes: reconcileViewChanges(
    model.changes,
    model.catalog ?? [],
    catalog,
    undefined,
    ({ id }) => !!model.writes[id],
  ),
});

type Input = { message: Message; accountId: string; viewId: string | null };
const transition = (
  model: Model,
  { message, accountId, viewId }: Input,
): Result =>
  Message.match(message, {
    Synced: ({ views }) => {
      const next = receive(model, views);
      // The first projection may come from disk. Confirm a missing bookmark.
      if (viewId && !find(next, viewId))
        return model.loadError && model.catalog
          ? { model: next }
          : load(next, accountId);
      return { model: { ...next, load: null, loadError: false } };
    },
    Load: () => load(model, accountId),
    Loaded: ({ request, views }) =>
      model.load === request
        ? {
            model: {
              ...(views ? receive(model, views) : model),
              load: null,
              loadError:
                views === null &&
                (!model.catalog || (viewId !== null && !find(model, viewId))),
            },
          }
        : { model },
    Create: () =>
      model.catalog && !isCreating(model)
        ? write(model, accountId, { _tag: "Create", id: crypto.randomUUID() })
        : { model },
    Save: ({ id, filters, sort, revision }) =>
      write(model, accountId, { _tag: "Save", id, filters, sort, revision }),
    Restore: ({ id, receipt }) =>
      write(model, accountId, { _tag: "Restore", id, receipt }),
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
                rename: { view, name: view.name, error: null },
              },
              Dialog.Message.RequestedOpen(),
            )
          : write(next, accountId, {
              _tag: "Delete",
              id: view.id,
              receipt: crypto.randomUUID(),
              revision: view.revision,
            });
      return { ...action, commands: [...commands, ...(action.commands ?? [])] };
    },
    GotDialog: ({ message }) => {
      if (
        message._tag === "RequestedClose" &&
        model.rename &&
        model.writes[model.rename.view.id]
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
      if (name === rename.view.name)
        return foldDialog(model, Dialog.Message.RequestedClose());
      return write(model, accountId, {
        _tag: "Rename",
        id: rename.view.id,
        revision: rename.view.revision,
        name,
      });
    },
    Wrote: ({ request, id, view, conflict }) => {
      const operation = model.writes[id];
      if (operation?.request !== request) return { model };
      const writes = { ...model.writes };
      delete writes[id];
      const next = { ...model, writes };
      const input = operation.input;
      if (!view) {
        if (input._tag === "Rename" && next.rename?.view.id === id)
          return {
            model: {
              ...next,
              rename: {
                ...next.rename,
                error: conflict
                  ? "The saved view changed. Reopen it and try again."
                  : "Could not rename the view. Try again.",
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
              title: conflict
                ? "The saved view changed. Reopen it and try again."
                : {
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
      const updated = {
        ...next,
        changes: recordViewChange(next.changes, view, input._tag === "Delete"),
      };
      switch (input._tag) {
        case "Create":
          return { model: updated, outMessage: OutMessage.Created({ id }) };
        case "Rename":
          return updated.rename?.view.id === id
            ? foldDialog(updated, Dialog.Message.RequestedClose())
            : { model: updated };
        case "Delete": {
          const index = views(model).findIndex((entry) => entry.id === id);
          const remaining = views(updated);
          return {
            model: updated,
            commands: [
              RecoverFocus({
                id: (remaining[index] ?? remaining.at(-1))?.id ?? null,
              }),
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

export const update = (model: Model, input: Input): Result => {
  const result = transition(model, input);
  const { message } = input;
  if (message._tag !== "Wrote") return result;
  const operation = model.writes[message.id];
  if (operation?.request !== message.request) return result;

  if (!message.conflict && !(message.view && model.load)) return result;
  const confirmation = load({ ...result.model, load: null }, input.accountId);
  return {
    ...result,
    model: confirmation.model,
    commands: [...(result.commands ?? []), ...(confirmation.commands ?? [])],
  };
};
