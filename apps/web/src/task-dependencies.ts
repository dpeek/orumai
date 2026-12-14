import { CommandMenu, Dialog } from "@orumai/ui";
import { Effect, Schema } from "effect";
import { Command, Render, type Update } from "foldkit";
import { defineMessageUnion } from "foldkit/message";
import { itemDependencyApi, type ItemEdge } from "./item-relations-contract.ts";
import {
  dependencyEdge,
  dependencyNeighbors,
  DependencySide as Side,
} from "./item-relationships.ts";
import { refreshItems } from "./item-replica.ts";
import { itemsAccountHeader } from "./item-sync-contract.ts";
import { ItemId } from "./items-contract.ts";
import { compareBinary } from "./replica-records.ts";
import {
  compareTitles,
  searchLimit,
  searchWords,
  sqliteLower,
} from "./search-contract.ts";
import type { Task } from "./tasks-contract.ts";

export type Side = typeof Side.Type;
const scope = { id: ItemId, side: Side };
const change = {
  side: Side,
  otherId: ItemId,
  adding: Schema.Boolean,
  request: ItemId,
};
export const Model = Schema.Struct({
  ...scope,
  accountId: Schema.String,
  dialog: Dialog.Model,
  picker: CommandMenu.Model,
  write: Schema.NullOr(Schema.Struct(change)),
  error: Schema.NullOr(Schema.String),
});
export type Model = typeof Model.Type;
const picker = (id: string) =>
  CommandMenu.init({ id: `dependency-picker-${id}` });
export const init = (accountId: string, id: string): Model => ({
  accountId,
  id,
  side: "dependsOn",
  dialog: Dialog.init({ id: `dependency-dialog-${id}` }),
  picker: picker(id),
  write: null,
  error: null,
});

export const Message = defineMessageUnion({
  Add: scope,
  Remove: { ...scope, otherId: ItemId },
  GotPicker: { ...scope, message: CommandMenu.Message },
  GotDialog: { id: Schema.optionalKey(ItemId), message: Dialog.Message },
  Saved: { request: ItemId, error: Schema.NullOr(Schema.String) },
  SessionExpired: { request: ItemId },
  Retry: {},
  Refreshed: {},
  Focused: {},
});
export type Message = typeof Message.Type;

export const linkedTasks = (
  tasks: readonly Task[],
  edges: readonly ItemEdge[],
  id: string,
  side: Side,
) => {
  const direct = dependencyNeighbors(edges, id, side);
  return tasks.filter((task) => direct.has(task.id)).sort(compareTitles);
};

export const choices = (
  tasks: readonly Task[],
  edges: readonly ItemEdge[],
  id: string,
  side: Side,
  query: string,
) => {
  const direct = dependencyNeighbors(edges, id, side);
  // A path in the opposite direction would turn the new edge into a cycle.
  const opposite = side === "dependsOn" ? "blocks" : "dependsOn";
  const cycles = dependencyNeighbors(edges, id, opposite, true);
  const words = searchWords(query).map(sqliteLower);
  return tasks
    .filter((task) => {
      if (task.id === id || direct.has(task.id) || cycles.has(task.id))
        return false;
      if (!words.length) return true;
      const title = sqliteLower(task.title);
      return words.every((word) => title.includes(word));
    })
    .sort((a, b) => b.updatedAt - a.updatedAt || compareBinary(b.id, a.id))
    .slice(0, searchLimit);
};

export const addButtonId = (id: string, side: Side) => `add-${side}-${id}`;
export const removeButtonId = (id: string, side: Side, other: string) =>
  `remove-${side}-${id}-${other}`;

const RecoverFocus = Command.define("RecoverDependencyFocus", {
  args: { ...scope, otherId: ItemId },
  messages: [Message.Focused],
  execute: ({ id, side, otherId }) =>
    Effect.gen(function* () {
      yield* Render.afterCommit;
      if (
        document.activeElement === document.body ||
        document.activeElement?.id === removeButtonId(id, side, otherId)
      )
        document
          .getElementById(addButtonId(id, side))
          ?.focus({ preventScroll: true });
      return Message.Focused();
    }),
});

const Refresh = Command.define("RefreshTaskDependencies", {
  args: { accountId: Schema.String },
  messages: [Message.Refreshed],
  execute: ({ accountId }) =>
    Effect.sync(() => {
      refreshItems(accountId);
      return Message.Refreshed();
    }),
});

const Save = Command.define("SaveTaskDependency", {
  args: { accountId: Schema.String, id: ItemId, ...change },
  messages: [Message.Saved, Message.SessionExpired],
  execute: ({ accountId, id, otherId, side, adding, request }) => {
    const { sourceId, targetId } = dependencyEdge(id, otherId, side);
    const failed = adding
      ? "Could not add the dependency. Try again."
      : "Could not remove the dependency. Try again.";
    return Effect.tryPromise(async (signal) => {
      const response = await fetch(itemDependencyApi(sourceId, targetId), {
        method: adding ? "PUT" : "DELETE",
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
        headers: { [itemsAccountHeader]: accountId, "x-effect-auth-csrf": "1" },
      });
      if (response.status === 401 || response.status === 403)
        return Message.SessionExpired({ request });
      refreshItems(accountId);
      const error =
        response.status === 204
          ? null
          : response.status === 409
            ? "This would create a dependency cycle. Choose another task."
            : response.status === 404
              ? "A task is no longer available."
              : failed;
      return Message.Saved({ request, error });
    }).pipe(
      Effect.orElseSucceed(() => Message.Saved({ request, error: failed })),
    );
  },
});

export const menu = CommandMenu.create<string>();
export const toDialog = (message: typeof Dialog.Message.Type, id?: string) =>
  Message.GotDialog({ message, ...(id ? { id } : {}) });
export const toPicker =
  ({ id, side }: Model) =>
  (message: typeof CommandMenu.Message.Type) =>
    Message.GotPicker({ id, side, message });
type Result = Update.ReturnWithOutMessage<Model, Message, "session-expired">;
const foldDialog = (
  model: Model,
  message: typeof Dialog.Message.Type,
): Result => {
  const { model: dialog, commands } = Dialog.update(model.dialog, message);
  return {
    model: { ...model, dialog, error: dialog.isOpen ? model.error : null },
    commands: Command.mapMessages(commands ?? [], (message) =>
      toDialog(message, model.id),
    ),
  };
};

const save = (
  model: Model,
  side: Side,
  otherId: string,
  adding: boolean,
): Result => {
  if (model.write || otherId === model.id || !Schema.is(ItemId)(otherId))
    return { model };
  const write = { side, otherId, adding, request: crypto.randomUUID() };
  return {
    model: { ...model, write, error: null },
    commands: [Save({ id: model.id, accountId: model.accountId, ...write })],
  };
};

export const update = (model: Model, message: Message): Result =>
  Message.match<Result>(message, {
    Add: ({ id, side }) =>
      id !== model.id || model.write || model.dialog.isOpen
        ? { model }
        : foldDialog(
            { ...model, side, picker: picker(id), error: null },
            Dialog.Message.RequestedOpen(),
          ),
    Remove: ({ id, side, otherId }) =>
      id !== model.id || model.dialog.isOpen
        ? { model }
        : save(model, side, otherId, false),
    GotDialog: ({ id, message }) =>
      (id && id !== model.id) ||
      (model.write && message._tag === "RequestedClose")
        ? { model }
        : foldDialog(model, message),
    GotPicker: ({ id, side, message }) => {
      if (
        !model.dialog.isOpen ||
        model.write ||
        model.id !== id ||
        model.side !== side
      )
        return { model };
      if (message._tag === "SelectedItem")
        return save(model, side, message.item, true);
      const result = menu.update(model.picker, message);
      return {
        model: {
          ...model,
          picker: result.model,
          error:
            result.model.inputValue === model.picker.inputValue
              ? model.error
              : null,
        },
        commands: Command.mapMessages(result.commands ?? [], toPicker(model)),
      };
    },
    Saved: ({ request, error }) => {
      const { write } = model;
      if (write?.request !== request) return { model };
      const next = { ...model, write: null, error };
      if (error) return { model: next };
      return write.adding
        ? foldDialog(next, Dialog.Message.RequestedClose())
        : {
            model: next,
            commands: [
              RecoverFocus({
                id: model.id,
                side: write.side,
                otherId: write.otherId,
              }),
            ],
          };
    },
    SessionExpired: ({ request }) =>
      request === model.write?.request
        ? { model, outMessage: "session-expired" }
        : { model },
    Retry: () => ({
      model,
      commands: [Refresh({ accountId: model.accountId })],
    }),
    Refreshed: () => ({ model }),
    Focused: () => ({ model }),
  });
