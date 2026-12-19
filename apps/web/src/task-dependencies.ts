import { matchMessage } from "@orumai/ui/match-message";
import { Dialog } from "@orumai/ui";
import { Effect, Schema } from "effect";
import * as Command from "./route-command.ts";
import * as Render from "./route-dom.ts";
import type * as Update from "./route-update.ts";
import { UiSchema as MessageSchema } from "effect/ui";
import { itemDependencyApi, type ItemEdge } from "./item-relations-contract.ts";
import {
  dependencyNeighbors,
  releasedDependencyStatus,
} from "./item-relationships.ts";
import { checkReplicaAccess } from "./browser-replica-caches.ts";
import { recheckItemAccess, refreshItems } from "./item-replica.ts";
import {
  ItemSource,
  itemCursor,
  itemsAccessHeader,
  itemsAccountHeader,
} from "./item-sync-contract.ts";
import { ItemId } from "./items-contract.ts";
import { compareBinary } from "./replica-records.ts";
import {
  compareTitles,
  matchesTitleWords,
  searchLimit,
  searchWords,
  workspaceDependencyChoicesApi,
  workspaceRelationApi,
} from "./search-contract.ts";
import { TaskStatus } from "./tasks-contract.ts";

const Choice = Schema.Struct({
  id: ItemId,
  title: Schema.String,
  status: TaskStatus,
});
export const DependencyChoices = Schema.Array(Choice);
export type Choice = typeof Choice.Type;
export type Prerequisite = Pick<Choice, "id" | "title"> & {
  status?: Choice["status"];
  blocked?: boolean;
};

const change = {
  otherId: ItemId,
  adding: Schema.Boolean,
  request: ItemId,
};
export const Model = Schema.Struct({
  accountId: Schema.String,
  id: ItemId,
  source: Schema.optionalKey(ItemSource),
  canEdit: Schema.Boolean,
  remote: Schema.Boolean,
  dialog: Dialog.Model,
  query: Schema.String,
  choiceRequest: Schema.NullOr(ItemId),
  matches: Schema.NullOr(DependencyChoices),
  write: Schema.NullOr(Schema.Struct(change)),
  error: Schema.NullOr(Schema.String),
});
export type Model = typeof Model.Type;
export const init = (
  accountId: string,
  id: string,
  source?: ItemSource,
  { canEdit = true, remote = false } = {},
): Model => ({
  ...(source ? { source } : {}),
  accountId,
  id,
  canEdit,
  remote,
  dialog: Dialog.init({ id: `dependency-dialog-${id}` }),
  query: "",
  choiceRequest: null,
  matches: null,
  write: null,
  error: null,
});

const scope = { id: ItemId };
export const Message = MessageSchema.TaggedEnum({
  Open: scope,
  CreatedPrerequisite: scope,
  Remove: { ...scope, otherId: ItemId },
  ChangedQuery: { ...scope, query: Schema.String },
  Picked: { ...scope, otherId: Schema.String },
  GotDialog: { ...scope, message: Dialog.Message },
  Found: { request: ItemId, matches: Schema.NullOr(DependencyChoices) },
  Saved: { request: ItemId, error: Schema.NullOr(Schema.String) },
  SessionExpired: { request: ItemId },
  Retry: {},
  RetryChoices: scope,
  Refreshed: {},
  Focused: {},
});
export type Message = typeof Message.Type;

export const linkedTasks = (
  tasks: readonly Choice[],
  edges: readonly ItemEdge[],
  id: string,
) => {
  const direct = dependencyNeighbors(edges, id, "dependsOn");
  return tasks.filter((task) => direct.has(task.id)).sort(compareTitles);
};

export const primaryPrerequisite = (rows: readonly Prerequisite[]) =>
  rows.find(({ status }) => status !== releasedDependencyStatus) ?? rows[0];

export const choices = <T extends Choice & { updatedAt: number }>(
  tasks: readonly T[],
  edges: readonly ItemEdge[],
  id: string,
  query: string,
) => {
  const direct = dependencyNeighbors(edges, id, "dependsOn");
  const cycles = dependencyNeighbors(edges, id, "blocks", true);
  const words = searchWords(query);
  return tasks
    .filter((task) => {
      if (task.id === id || direct.has(task.id) || cycles.has(task.id))
        return false;
      return matchesTitleWords(task.title, words);
    })
    .sort((a, b) => b.updatedAt - a.updatedAt || compareBinary(b.id, a.id))
    .slice(0, searchLimit);
};

export const triggerId = (id: string) => `depends-on-${id}`;
export const pickerId = (id: string) => `dependency-picker-${id}`;
export const removeButtonId = (id: string, other: string) =>
  `remove-dependency-${id}-${other}`;

const RecoverFocus = Command.define("RecoverDependencyFocus", {
  args: { ...scope, otherId: ItemId },
  messages: [Message.Focused],
  execute: ({ id, otherId }) =>
    Effect.gen(function* () {
      yield* Render.afterCommit;
      if (
        document.activeElement === document.body ||
        document.activeElement?.id === removeButtonId(id, otherId)
      )
        document
          .getElementById(`${pickerId(id)}-input`)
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

const Find = Command.define("FindTaskPrerequisites", {
  args: {
    accountId: Schema.String,
    source: ItemSource,
    id: ItemId,
    query: Schema.String,
    request: ItemId,
  },
  messages: [Message.Found, Message.SessionExpired],
  execute: ({ accountId, source, id, query, request }) =>
    Effect.tryPromise(async (signal) => {
      const params = new URLSearchParams({ q: query });
      const response = await fetch(
        `${workspaceDependencyChoicesApi(source.workspaceId, id)}?${params}`,
        {
          signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
          cache: "no-store",
          headers: {
            [itemsAccountHeader]: accountId,
            [itemsAccessHeader]: itemCursor(source, 0),
          },
        },
      );
      checkReplicaAccess(response, accountId, source);
      if (response.status === 401 || response.status === 403)
        return Message.SessionExpired({ request });
      if (response.status === 404)
        recheckItemAccess(accountId, source.workspaceId);
      const matches = response.ok
        ? Schema.decodeUnknownSync(DependencyChoices)(await response.json())
        : null;
      return Message.Found({ request, matches });
    }).pipe(
      Effect.delay(query ? 180 : 0),
      Effect.orElseSucceed(() => Message.Found({ request, matches: null })),
    ),
});

const Save = Command.define("SaveTaskDependency", {
  args: {
    accountId: Schema.String,
    source: Schema.optionalKey(ItemSource),
    ...scope,
    ...change,
  },
  messages: [Message.Saved, Message.SessionExpired],
  execute: ({ accountId, source, id, otherId, adding, request }) => {
    const failed = adding
      ? "Could not add the dependency. Try again."
      : "Could not remove the dependency. Try again.";
    return Effect.tryPromise(async (signal) => {
      const path = source
        ? workspaceRelationApi(source.workspaceId, id, "dependency", otherId)
        : itemDependencyApi(id, otherId);
      const response = await fetch(path, {
        method: adding ? "PUT" : "DELETE",
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
        headers: {
          [itemsAccountHeader]: accountId,
          ...(source ? { [itemsAccessHeader]: itemCursor(source, 0) } : {}),
          "x-effect-auth-csrf": "1",
        },
      });
      if (response.status === 401 || response.status === 403)
        return Message.SessionExpired({ request });
      if (source && response.status === 404)
        recheckItemAccess(accountId, source.workspaceId);
      else refreshItems(accountId, source);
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

export const toDialog = (message: typeof Dialog.Message.Type, id: string) =>
  Message.GotDialog({ message, id });
type Result = Update.ReturnWithOutMessage<Model, Message, "session-expired">;
const foldDialog = (
  model: Model,
  message: typeof Dialog.Message.Type,
): Result => {
  const { model: dialog, commands } = Dialog.update(model.dialog, message);
  return {
    model: dialog.isOpen
      ? { ...model, dialog }
      : { ...model, dialog, error: null, matches: null, choiceRequest: null },
    commands: Command.mapMessages(commands ?? [], (message) =>
      toDialog(message, model.id),
    ),
  };
};

const find = (model: Model): Result => {
  if (!model.remote || !model.source || !model.canEdit) return { model };
  const { accountId, id, query, source } = model;
  const request = crypto.randomUUID();
  return {
    model: { ...model, choiceRequest: request, matches: null },
    commands: [Find({ accountId, source, id, query, request })],
  };
};

export const canChange = (model: Model, id: string) =>
  model.canEdit && model.dialog.isOpen && !model.write && model.id === id;

const save = (model: Model, otherId: string, adding: boolean): Result => {
  if (otherId === model.id || !Schema.is(ItemId)(otherId)) return { model };
  const write = { otherId, adding, request: crypto.randomUUID() };
  return {
    model: { ...model, write, error: null },
    commands: [
      Save({
        id: model.id,
        accountId: model.accountId,
        ...(model.source ? { source: model.source } : {}),
        ...write,
      }),
    ],
  };
};

export const update = (model: Model, message: Message): Result =>
  matchMessage<Result>()(message, {
    CreatedPrerequisite: ({ id }) =>
      canChange(model, id)
        ? foldDialog(model, Dialog.Message.RequestedClose())
        : { model },
    Open: ({ id }) =>
      id !== model.id || model.dialog.isOpen
        ? { model }
        : find(
            foldDialog({ ...model, query: "" }, Dialog.Message.RequestedOpen())
              .model,
          ),
    Remove: ({ id, otherId }) =>
      canChange(model, id) ? save(model, otherId, false) : { model },
    GotDialog: ({ id, message }) =>
      id !== model.id || (model.write && message._tag === "RequestedClose")
        ? { model }
        : foldDialog(model, message),
    ChangedQuery: ({ id, query }) =>
      !canChange(model, id) || query === model.query
        ? { model }
        : find({ ...model, query, error: null }),
    Picked: ({ id, otherId }) =>
      canChange(model, id) &&
      (!model.remote || model.matches?.some((match) => match.id === otherId))
        ? save(model, otherId, true)
        : { model },
    Found: ({ request, matches }) =>
      request === model.choiceRequest
        ? { model: { ...model, matches, choiceRequest: null } }
        : { model },
    RetryChoices: ({ id }) => (canChange(model, id) ? find(model) : { model }),
    Saved: ({ request, error }) => {
      const { write } = model;
      if (write?.request !== request) return { model };
      const next = { ...model, write: null, error };
      if (error) return { model: next };
      if (write.adding)
        return foldDialog(next, Dialog.Message.RequestedClose());
      const refreshed = find(next);
      return {
        model: refreshed.model,
        commands: [
          ...(refreshed.commands ?? []),
          RecoverFocus({ id: model.id, otherId: write.otherId }),
        ],
      };
    },
    SessionExpired: ({ request }) =>
      request === model.write?.request || request === model.choiceRequest
        ? { model, outMessage: "session-expired" }
        : { model },
    Retry: () => ({
      model,
      commands: [Refresh({ accountId: model.accountId })],
    }),
    Refreshed: () => ({ model }),
    Focused: () => ({ model }),
  });
