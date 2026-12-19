import { matchMessage } from "@orumai/ui/match-message";
import { Dialog } from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import * as Command from "./route-command.ts";
import * as Update from "./route-update.ts";
import { focus } from "./route-dom.ts";
import { UiSchema as MessageSchema } from "effect/ui";
import {
  ItemQuerySessionExpired,
  queryItemIndex,
  queryPrivateRelationChoices,
  readPrivateRelatedItems,
} from "./item-query.ts";
import { ItemReference } from "./item-reference-contract.ts";
import { PrivateRelatedItem } from "./item-relations-contract.ts";
import {
  ItemSource,
  sameItemSource,
  type ItemIndex,
} from "./item-sync-contract.ts";
import { ItemId } from "./items-contract.ts";
import {
  searchLimit,
  type SearchWorkspace,
  type ItemSearchResult,
} from "./search-contract.ts";
import { workspaceSourceLabel } from "./workspace.ts";
import { WorkspaceId } from "./workspaces-contract.ts";

export const Model = Schema.Struct({
  dialog: Dialog.Model,
  query: Schema.String,
});
export type Model = typeof Model.Type;
export const initial: Model = {
  dialog: Dialog.init({ id: "relation-filter-dialog" }),
  query: "",
};
export const Message = MessageSchema.TaggedEnum({
  Open: {},
  Clear: {},
  Focused: {},
  GotDialog: { message: Dialog.Message },
  ChangedQuery: { query: Schema.String },
  Picked: {
    id: Schema.String,
    workspaceId: Schema.optionalKey(WorkspaceId),
  },
});
export type Message = typeof Message.Type;
export const OutMessage = MessageSchema.TaggedEnum({
  Selected: {
    id: Schema.NullOr(ItemId),
    workspaceId: Schema.optionalKey(WorkspaceId),
  },
});
export type OutMessage = typeof OutMessage.Type;

export const triggerId = "relation-filter-trigger";
const FocusTrigger = Command.define("FocusRelationFilter", {
  messages: [Message.Focused],
  execute: focus(`#${triggerId}`, { preventScroll: true }).pipe(
    Effect.ignore,
    Effect.as(Message.Focused()),
  ),
});

// Read the current snapshot at render time. A saved filter retains just
// the item's identity, even if it is renamed or is no longer available.
export const selectedTitle = (
  index: ItemIndex | null,
  failed: boolean,
  id: string,
) => {
  if (!index && !failed) return "Loading…";
  return (
    index?.items.find((item) => item.id === id)?.title ?? "Unavailable item"
  );
};

export const choices = (index: ItemIndex | null, query: string) =>
  index ? queryItemIndex(index, { query, limit: searchLimit }) : [];

export type RelationWorkspace = SearchWorkspace & {
  index: ItemIndex | null;
  choices?: readonly ItemSearchResult[];
};

type Choice = {
  id: string;
  title: string;
  kind: typeof PrivateRelatedItem.Type.kind;
  value: string;
  workspaceId?: string;
  group?: string;
  private?: true;
};

export const workspaceChoices = (
  workspaces: readonly RelationWorkspace[],
  query: string,
  privateFilter?: PrivateModel,
  target: PrivateKind = "mail",
) => {
  // In a Mail-only search, the other end of the link must be an eligible
  // workspace item. Only the private endpoint knows which ones are allowed.
  const privateItems: Choice[] = privateFilter?.access
    ? (privateFilter.choices ?? []).flatMap(({ id, title, kind, reference }) =>
        reference.source === target &&
        (kind === "mail-conversation") === (target === "mail")
          ? [
              {
                id,
                title,
                kind,
                value: `${target}/${id}`,
                private: true,
                ...(target === "mail" && { group: "mail" }),
              },
            ]
          : [],
      )
    : [];
  if (target === "workspace") return { groups: [], items: privateItems };

  const matches = workspaces
    .map((workspace) => ({
      workspace,
      rows: workspace.choices ?? choices(workspace.index, query),
    }))
    .filter(({ rows }) => rows.length);
  const groups =
    matches.length > 1 || privateItems.length
      ? matches.map(({ workspace }) => ({
          id: workspace.id,
          label: workspaceSourceLabel(workspace, workspaces),
        }))
      : [];
  const items: Choice[] = matches.flatMap(({ workspace, rows }) =>
    rows.map(({ id, title, kind }) => ({
      id,
      title,
      kind,
      value: workspace.initial ? id : `${workspace.id}/${id}`,
      ...(!workspace.initial && { workspaceId: workspace.id }),
      ...(groups.length > 0 && { group: workspace.id }),
    })),
  );
  if (privateItems.length) groups.push({ id: "mail", label: "Mail" });
  return { groups, items: [...items, ...privateItems] };
};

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
export const update = (model: Model, message: Message): Result =>
  matchMessage<Result>()(message, {
    Open: () =>
      model.dialog.isOpen
        ? { model }
        : foldDialog({ ...model, query: "" }, Dialog.Message.RequestedOpen()),
    Clear: () => ({
      model,
      commands: [FocusTrigger()],
      outMessage: OutMessage.Selected({ id: null }),
    }),
    Focused: () => ({ model }),
    GotDialog: ({ message }) => foldDialog(model, message),
    ChangedQuery: ({ query }) =>
      !model.dialog.isOpen || query === model.query
        ? { model }
        : { model: { ...model, query } },
    Picked: ({ id, workspaceId }) =>
      !model.dialog.isOpen || !Schema.is(ItemId)(id)
        ? { model }
        : {
            ...foldDialog(model, Dialog.Message.RequestedClose()),
            outMessage: OutMessage.Selected({
              id,
              ...(workspaceId && { workspaceId }),
            }),
          },
  });

const PrivateKind = Schema.Literals(["workspace", "mail"]);
export type PrivateKind = typeof PrivateKind.Type;
const PrivateChoices = Schema.Array(PrivateRelatedItem);
const PrivateSelection = Schema.Struct({
  reference: ItemReference,
  title: Schema.String,
});
export const PrivateModel = Schema.Struct({
  picker: Model,
  access: Schema.NullOr(ItemSource),
  selection: Schema.NullOr(PrivateSelection),
  choices: Schema.NullOr(PrivateChoices),
  members: Schema.NullOr(Schema.Array(ItemId)),
  choiceRequest: Schema.NullOr(Schema.String),
  memberRequest: Schema.NullOr(Schema.String),
});
export type PrivateModel = typeof PrivateModel.Type;
export const initialPrivate: PrivateModel = {
  picker: {
    ...initial,
    dialog: Dialog.init({ id: "private-relation-filter-dialog" }),
  },
  access: null,
  selection: null,
  choices: null,
  members: null,
  choiceRequest: null,
  memberRequest: null,
};
export const clearPrivateSelection = (model: PrivateModel): PrivateModel => ({
  ...model,
  selection: null,
  members: null,
  memberRequest: null,
});

export const withPicker = (model: PrivateModel, picker: Model): PrivateModel =>
  picker.dialog.isOpen
    ? { ...model, picker }
    : { ...model, picker, choiceRequest: null, choices: null };

export const privateTriggerId = "private-relation-filter-trigger";
export const PrivateMessage = MessageSchema.TaggedEnum({
  Open: { kind: PrivateKind },
  GotDialog: { message: Dialog.Message },
  ChangedQuery: { query: Schema.String, kind: PrivateKind },
  Picked: { id: ItemId },
  Clear: {},
  Focused: {},
  LoadedChoices: {
    request: Schema.String,
    items: Schema.NullOr(PrivateChoices),
  },
  LoadedMembers: {
    request: Schema.String,
    members: Schema.NullOr(Schema.Array(ItemId)),
  },
  SessionExpired: { request: Schema.String },
});
export type PrivateMessage = typeof PrivateMessage.Type;

const PrivateFocus = Command.define("FocusPrivateRelationFilter", {
  messages: [PrivateMessage.Focused],
  execute: focus(`#${privateTriggerId}`, { preventScroll: true }).pipe(
    Effect.ignore,
    Effect.as(PrivateMessage.Focused()),
  ),
});

const privateRequest = {
  request: Schema.String,
  accountId: Schema.String,
  access: ItemSource,
};
const LoadChoices = Command.define("LoadPrivateRelationFilterChoices", {
  args: { ...privateRequest, kind: PrivateKind, query: Schema.String },
  messages: [PrivateMessage.LoadedChoices, PrivateMessage.SessionExpired],
  execute: ({ request, accountId, access, kind, query }) =>
    Effect.tryPromise(async (signal) =>
      PrivateMessage.LoadedChoices({
        request,
        items: await queryPrivateRelationChoices(
          accountId,
          access,
          kind,
          query,
          signal,
        ),
      }),
    ).pipe(
      Effect.delay(query ? 180 : 0),
      Effect.catch((error) =>
        Effect.succeed(
          error.cause instanceof ItemQuerySessionExpired
            ? PrivateMessage.SessionExpired({ request })
            : PrivateMessage.LoadedChoices({ request, items: null }),
        ),
      ),
    ),
});

const LoadMembers = Command.define("LoadPrivateRelationFilterMembers", {
  args: { ...privateRequest, reference: ItemReference },
  messages: [PrivateMessage.LoadedMembers, PrivateMessage.SessionExpired],
  execute: ({ request, accountId, access, reference }) =>
    Effect.tryPromise(async (signal) => {
      const related = await readPrivateRelatedItems(
        accountId,
        access,
        { origin: reference },
        signal,
      );
      return PrivateMessage.LoadedMembers({
        request,
        members: related?.items.map(({ id }) => id) ?? null,
      });
    }).pipe(
      Effect.catch((error) =>
        Effect.succeed(
          error.cause instanceof ItemQuerySessionExpired
            ? PrivateMessage.SessionExpired({ request })
            : PrivateMessage.LoadedMembers({ request, members: null }),
        ),
      ),
    ),
});

type PrivateResult = Update.Return<PrivateModel, PrivateMessage>;
export const requestChoices = (
  model: PrivateModel,
  accountId: string,
  kind: PrivateKind,
): PrivateResult => {
  const choiceRequest = model.access ? crypto.randomUUID() : null;
  return {
    model: { ...model, choices: null, choiceRequest },
    commands:
      choiceRequest && model.access
        ? [
            LoadChoices({
              request: choiceRequest,
              accountId,
              access: model.access,
              kind,
              query: model.picker.query,
            }),
          ]
        : [],
  };
};

export const refreshPrivate = (
  model: PrivateModel,
  accountId: string,
  access: ItemSource | null,
  kind: PrivateKind,
): PrivateResult => {
  const memberRequest = model.selection && access ? crypto.randomUUID() : null;
  const next = {
    ...model,
    access,
    memberRequest,
    members: null,
    choices: null,
    choiceRequest: null,
  };
  const choices = next.picker.dialog.isOpen
    ? requestChoices(next, accountId, kind)
    : { model: next };
  return {
    ...choices,
    commands: [
      ...(choices.commands ?? []),
      ...(memberRequest && access && model.selection
        ? [
            LoadMembers({
              request: memberRequest,
              accountId,
              access,
              reference: model.selection.reference,
            }),
          ]
        : []),
    ],
  };
};

export const samePrivateAccess = (
  previous: ItemSource | null,
  source: ItemSource | null,
) =>
  source === null
    ? previous === null
    : sameItemSource(previous ?? undefined, source);

export const updatePrivate = (
  model: PrivateModel,
  message: PrivateMessage,
  accountId: string,
  kind: PrivateKind,
): PrivateResult => {
  const dialog = (message: typeof Dialog.Message.Type) => ({
    ...model.picker,
    dialog: Dialog.update(model.picker.dialog, message).model,
  });
  return matchMessage<PrivateResult>()(message, {
    Open: (message) =>
      model.picker.dialog.isOpen || message.kind !== kind
        ? { model }
        : requestChoices(
            {
              ...model,
              picker: { ...dialog(Dialog.Message.RequestedOpen()), query: "" },
            },
            accountId,
            kind,
          ),
    GotDialog: ({ message }) => ({ model: withPicker(model, dialog(message)) }),
    ChangedQuery: (message) =>
      !model.picker.dialog.isOpen ||
      message.kind !== kind ||
      message.query === model.picker.query
        ? { model }
        : requestChoices(
            { ...model, picker: { ...model.picker, query: message.query } },
            accountId,
            kind,
          ),
    Picked: ({ id }) => {
      const item = model.choices?.find((choice) => choice.id === id);
      if (
        !model.picker.dialog.isOpen ||
        !item ||
        item.reference.source !== kind
      )
        return { model };
      const { reference, title } = item;
      return refreshPrivate(
        {
          ...model,
          picker: dialog(Dialog.Message.RequestedClose()),
          selection: { reference, title },
        },
        accountId,
        model.access,
        kind,
      );
    },
    Clear: () => ({
      model: clearPrivateSelection(model),
      commands: [PrivateFocus()],
    }),
    Focused: () => ({ model }),
    LoadedChoices: ({ request, items }) =>
      request !== model.choiceRequest
        ? { model }
        : { model: { ...model, choices: items, choiceRequest: null } },
    LoadedMembers: ({ request, members }) =>
      request !== model.memberRequest
        ? { model }
        : { model: { ...model, members, memberRequest: null } },
    SessionExpired: () => ({ model }),
  });
};
