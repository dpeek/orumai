import { Dialog } from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import { Command, Update } from "foldkit";
import { focus } from "foldkit/dom";
import { defineMessageUnion } from "foldkit/message";
import { refreshItems } from "./item-replica.ts";
import { itemsAccountHeader } from "./item-sync-contract.ts";
import { ItemId } from "./items-contract.ts";
import {
  SavedView,
  SavedViewDefinition,
  SavedViewWrite,
  savedViewsApi,
  personalViewsApi,
  isPersonalView,
  ViewName,
} from "./saved-views-contract.ts";

const context = { accountId: Schema.String, definition: SavedViewDefinition };
const existing = { ...context, view: SavedView };
const Draft = Schema.Union([
  Schema.TaggedStruct("Create", { ...context, id: ItemId }),
  Schema.TaggedStruct("Save", existing),
  Schema.TaggedStruct("Rename", existing),
  Schema.TaggedStruct("Delete", existing),
]);
const Failure = Schema.Literals(["invalid", "conflict", "offline", "failed"]);
export const Model = Schema.Struct({
  open: Schema.Boolean,
  dialog: Dialog.Model,
  deleteDialogOpen: Schema.Boolean,
  draft: Schema.NullOr(Draft),
  name: Schema.String,
  pending: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Failure),
});
export type Model = typeof Model.Type;
export const initial: Model = {
  open: false,
  dialog: Dialog.init({ id: "saved-view-dialog" }),
  deleteDialogOpen: false,
  draft: null,
  name: "",
  pending: null,
  error: null,
};

const request = { request: Schema.String };
export const Message = defineMessageUnion({
  ChangedOpen: { open: Schema.Boolean },
  Create: context,
  Save: existing,
  Rename: existing,
  Delete: existing,
  ChangedName: { name: Schema.String },
  Focused: {},
  Submit: {},
  DismissedDeleteDialog: {},
  ClosedDeleteDialog: {},
  GotDialog: { message: Dialog.Message },
  Saved: { ...request, view: SavedView },
  Deleted: request,
  Failed: { ...request, error: Failure },
  SessionExpired: request,
});
export type Message = typeof Message.Type;
export const OutMessage = defineMessageUnion({
  Saved: { view: SavedView, created: Schema.Boolean },
  Deleted: { id: ItemId },
  SessionExpired: {},
});
export type OutMessage = typeof OutMessage.Type;

export const nameId = "saved-view-name";
const FocusName = Command.define("FocusSavedViewName", {
  messages: [Message.Focused],
  execute: focus(`#${nameId}`).pipe(
    Effect.ignore,
    Effect.as(Message.Focused()),
  ),
});

const Write = Command.define("WriteSavedView", {
  args: {
    ...request,
    accountId: Schema.String,
    input: SavedViewWrite,
    personal: Schema.Boolean,
  },
  messages: [
    Message.Saved,
    Message.Deleted,
    Message.Failed,
    Message.SessionExpired,
  ],
  execute: ({ request, accountId, input, personal }) =>
    Effect.tryPromise(async (signal) => {
      if (globalThis.navigator?.onLine === false)
        return Message.Failed({ request, error: "offline" });
      const response = await fetch(
        personal ? personalViewsApi : savedViewsApi,
        {
          method: "POST",
          signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
          cache: "no-store",
          headers: {
            [itemsAccountHeader]: accountId,
            "content-type": "application/json",
            "x-effect-auth-csrf": "1",
          },
          body: JSON.stringify(input),
        },
      );
      if (response.status === 401 || response.status === 403)
        return Message.SessionExpired({ request });
      if (response.status === 409 || response.status === 404) {
        refreshItems(accountId);
        return Message.Failed({ request, error: "conflict" });
      }
      if (!response.ok) return Message.Failed({ request, error: "failed" });
      refreshItems(accountId);
      if (input._tag === "Delete") {
        if (response.status !== 204)
          return Message.Failed({ request, error: "failed" });
        return Message.Deleted({ request });
      }
      const view = Schema.decodeUnknownSync(SavedView)(await response.json());
      if (view.id !== input.id)
        return Message.Failed({ request, error: "failed" });
      return Message.Saved({ request, view });
    }).pipe(
      Effect.orElseSucceed(() => Message.Failed({ request, error: "failed" })),
    ),
});

export const toDialog = (message: typeof Dialog.Message.Type) =>
  Message.GotDialog({ message });
const foldDialog = Update.foldChild({
  update: Dialog.update,
  read: (model: Model) => Option.some(model.dialog),
  write: (model, dialog) => ({ ...model, dialog }),
  toParentMessage: toDialog,
  foldOutMessage: () => (model) => ({ model }),
});
type Result = Update.ReturnWithOutMessage<Model, Message, OutMessage>;

const close = (model: Model) =>
  foldDialog(
    { ...model, pending: null, draft: null, name: "", error: null },
    Dialog.Message.RequestedClose(),
  );

const submit = (model: Model): Result => {
  const { draft } = model;
  if (!draft || model.pending || model.error === "conflict") return { model };
  const name = model.name.trim();
  if (draft._tag !== "Delete" && !Schema.is(ViewName)(name))
    return { model: { ...model, error: "invalid" }, commands: [FocusName()] };
  if (draft._tag === "Rename" && name === draft.view.name) return close(model);

  let input: SavedViewWrite;
  if (draft._tag === "Create") {
    input = {
      _tag: "Create",
      id: draft.id,
      name,
      definition: draft.definition,
    };
  } else {
    const { id, revision, definition } = draft.view;
    // Renaming must not also commit local edits to the filters or columns.
    input =
      draft._tag === "Delete"
        ? { _tag: "Delete", id, revision }
        : {
            _tag: "Update",
            id,
            revision,
            name,
            definition: draft._tag === "Rename" ? definition : draft.definition,
          };
  }
  const pending = crypto.randomUUID();
  return {
    model: { ...model, pending, error: null },
    commands: [
      Write({
        request: pending,
        accountId: draft.accountId,
        input,
        personal: isPersonalView(
          draft._tag === "Create" ? draft.definition : draft.view.definition,
        ),
      }),
    ],
  };
};

const begin = (model: Model, draft: typeof Draft.Type): Result => {
  if (model.pending || model.dialog.isOpen || model.draft?._tag === "Delete")
    return { model };
  const next = {
    ...model,
    open: false,
    draft,
    name: draft._tag === "Create" ? "" : draft.view.name,
    error: null,
  };
  if (draft._tag === "Delete")
    return { model: { ...next, deleteDialogOpen: true } };
  return draft._tag === "Save"
    ? submit(next)
    : foldDialog(next, Dialog.Message.RequestedOpen());
};

export const update = (model: Model, message: Message): Result =>
  Message.match<Result>(message, {
    ChangedOpen: ({ open }) => ({ model: { ...model, open } }),
    Create: ({ accountId, definition }) =>
      begin(model, {
        _tag: "Create",
        id: crypto.randomUUID(),
        accountId,
        definition,
      }),
    Save: (draft) => begin(model, draft),
    Rename: (draft) => begin(model, draft),
    Delete: (draft) => begin(model, draft),
    Focused: () => ({ model }),
    DismissedDeleteDialog: () => ({
      model: model.pending ? model : { ...model, deleteDialogOpen: false },
    }),
    ClosedDeleteDialog: () => ({
      model:
        model.deleteDialogOpen || model.draft?._tag !== "Delete"
          ? model
          : { ...model, draft: null, name: "", error: null },
    }),
    GotDialog: ({ message }) => {
      if (message._tag === "RequestedClose")
        return model.pending ? { model } : close(model);
      return foldDialog(model, message);
    },
    ChangedName: ({ name }) => ({
      model:
        model.pending || !model.dialog.isOpen
          ? model
          : {
              ...model,
              name,
              error: model.error === "conflict" ? model.error : null,
            },
    }),
    Submit: () => {
      if (!model.dialog.isOpen && !model.deleteDialogOpen) return { model };
      if (
        model.error !== "conflict" ||
        !model.draft ||
        model.draft._tag === "Delete"
      )
        return submit(model);
      // Keep the user's edits, but never retry against a different revision.
      const { accountId, definition } = model.draft;
      return {
        model: {
          ...model,
          error: null,
          draft: {
            _tag: "Create",
            id: crypto.randomUUID(),
            accountId,
            definition,
          },
        },
        commands: [FocusName()],
      };
    },
    Failed: ({ request, error }) => {
      if (request !== model.pending) return { model };
      const next = { ...model, pending: null, error };
      return model.dialog.isOpen || model.deleteDialogOpen
        ? { model: next }
        : foldDialog(next, Dialog.Message.RequestedOpen());
    },
    SessionExpired: ({ request }) =>
      request === model.pending
        ? { model: initial, outMessage: OutMessage.SessionExpired() }
        : { model },
    Saved: ({ request, view }) =>
      request === model.pending && model.draft && model.draft._tag !== "Delete"
        ? {
            ...close(model),
            outMessage: OutMessage.Saved({
              view,
              created: model.draft._tag === "Create",
            }),
          }
        : { model },
    Deleted: ({ request }) =>
      request === model.pending && model.draft?._tag === "Delete"
        ? {
            model: { ...model, deleteDialogOpen: false, pending: null },
            outMessage: OutMessage.Deleted({ id: model.draft.view.id }),
          }
        : { model },
  });
