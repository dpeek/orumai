import { Dialog } from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import { Command, Update } from "foldkit";
import { focus } from "foldkit/dom";
import { defineMessageUnion } from "foldkit/message";
import { queryItemIndex } from "./item-query.ts";
import { TaskRelation, taskRelations } from "./item-relationships.ts";
import type { ItemIndex } from "./item-sync-contract.ts";
import { ItemId } from "./items-contract.ts";
import { searchLimit, type SearchWorkspace } from "./search-contract.ts";
import { workspaceSourceLabel } from "./workspace.ts";
import { WorkspaceId } from "./workspaces-contract.ts";

export const Model = Schema.Struct({
  dialog: Dialog.Model,
  query: Schema.String,
  relationType: Schema.NullOr(TaskRelation),
});
export type Model = typeof Model.Type;
export const initial: Model = {
  dialog: Dialog.init({ id: "relation-filter-dialog" }),
  query: "",
  relationType: null,
};
const relation = { relationType: Schema.NullOr(TaskRelation) };
export const Message = defineMessageUnion({
  Open: relation,
  ChangedRelation: relation,
  Clear: {},
  Focused: {},
  GotDialog: { message: Dialog.Message },
  ChangedQuery: { ...relation, query: Schema.String },
  Picked: {
    ...relation,
    id: Schema.String,
    workspaceId: Schema.optionalKey(WorkspaceId),
  },
});
export type Message = typeof Message.Type;
export const OutMessage = defineMessageUnion({
  Selected: {
    id: Schema.NullOr(ItemId),
    workspaceId: Schema.optionalKey(WorkspaceId),
    relationType: Schema.optionalKey(TaskRelation),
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

export const targetKind = (relation: TaskRelation | null) =>
  relation === null ? undefined : taskRelations[relation].target;

export const choices = (
  index: ItemIndex | null,
  query: string,
  relation: TaskRelation | null = null,
) =>
  index
    ? queryItemIndex(index, {
        query,
        kind: targetKind(relation),
        limit: searchLimit,
      })
    : [];

export type RelationWorkspace = SearchWorkspace & { index: ItemIndex | null };

export const workspaceChoices = (
  workspaces: readonly RelationWorkspace[],
  query: string,
  relation: TaskRelation | null,
) => {
  const matches = workspaces
    .map((workspace) => ({
      workspace,
      rows: choices(workspace.index, query, relation),
    }))
    .filter(({ rows }) => rows.length);
  const groups =
    matches.length > 1
      ? matches.map(({ workspace }) => ({
          id: workspace.id,
          label: workspaceSourceLabel(workspace, workspaces),
        }))
      : [];
  const items = matches.flatMap(({ workspace, rows }) =>
    rows.map(({ id, title, kind }) => ({
      id,
      title,
      kind,
      value: workspace.initial ? id : `${workspace.id}/${id}`,
      ...(!workspace.initial && { workspaceId: workspace.id }),
      ...(groups.length > 0 && { group: workspace.id }),
    })),
  );
  return { groups, items };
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
  Message.match<Result>(message, {
    Open: ({ relationType }) =>
      model.dialog.isOpen
        ? { model }
        : foldDialog(
            { ...model, query: "", relationType },
            Dialog.Message.RequestedOpen(),
          ),
    ChangedRelation: ({ relationType }) =>
      !model.dialog.isOpen || relationType === model.relationType
        ? { model }
        : { model: { ...model, query: "", relationType } },
    Clear: () => ({
      model,
      commands: [FocusTrigger()],
      outMessage: OutMessage.Selected({ id: null }),
    }),
    Focused: () => ({ model }),
    GotDialog: ({ message }) => foldDialog(model, message),
    ChangedQuery: ({ query, relationType }) =>
      !model.dialog.isOpen ||
      model.relationType !== relationType ||
      query === model.query
        ? { model }
        : { model: { ...model, query } },
    Picked: ({ id, relationType, workspaceId }) =>
      !model.dialog.isOpen ||
      model.relationType !== relationType ||
      !Schema.is(ItemId)(id)
        ? { model }
        : {
            ...foldDialog(model, Dialog.Message.RequestedClose()),
            outMessage: OutMessage.Selected({
              id,
              ...(workspaceId && { workspaceId }),
              ...(relationType && { relationType }),
            }),
          },
  });
