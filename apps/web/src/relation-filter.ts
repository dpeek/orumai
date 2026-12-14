import { CommandMenu, Dialog } from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import { Command, Update } from "foldkit";
import { focus } from "foldkit/dom";
import { defineMessageUnion } from "foldkit/message";
import { queryItemIndex } from "./item-query.ts";
import { TaskRelation, taskRelations } from "./item-relationships.ts";
import type { ItemIndex } from "./item-sync-contract.ts";
import { ItemId } from "./items-contract.ts";
import { searchLimit } from "./search-contract.ts";

export const Model = Schema.Struct({
  dialog: Dialog.Model,
  picker: CommandMenu.Model,
  relationType: Schema.NullOr(TaskRelation),
});
export type Model = typeof Model.Type;
export const initial: Model = {
  dialog: Dialog.init({ id: "relation-filter-dialog" }),
  picker: CommandMenu.init({ id: "relation-filter-picker" }),
  relationType: null,
};
export const Message = defineMessageUnion({
  Open: { relationType: Schema.NullOr(TaskRelation) },
  ChangedRelation: { relationType: Schema.NullOr(TaskRelation) },
  Clear: {},
  Focused: {},
  GotDialog: { message: Dialog.Message },
  GotPicker: { message: CommandMenu.Message },
});
export type Message = typeof Message.Type;
export const OutMessage = defineMessageUnion({
  Selected: {
    id: Schema.NullOr(ItemId),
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
// the ID, even if the item is renamed or is no longer available.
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

export const menu = CommandMenu.create<string>();
export const toPicker = (message: typeof CommandMenu.Message.Type) =>
  Message.GotPicker({ message });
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
            { ...model, picker: initial.picker, relationType },
            Dialog.Message.RequestedOpen(),
          ),
    ChangedRelation: ({ relationType }) =>
      !model.dialog.isOpen || relationType === model.relationType
        ? { model }
        : { model: { ...model, picker: initial.picker, relationType } },
    Clear: () => ({
      model,
      commands: [FocusTrigger()],
      outMessage: OutMessage.Selected({ id: null }),
    }),
    Focused: () => ({ model }),
    GotDialog: ({ message }) => foldDialog(model, message),
    GotPicker: ({ message }) => {
      if (!model.dialog.isOpen) return { model };
      if (message._tag === "SelectedItem") {
        if (!Schema.is(ItemId)(message.item)) return { model };
        return {
          ...foldDialog(model, Dialog.Message.RequestedClose()),
          outMessage: OutMessage.Selected({
            id: message.item,
            ...(model.relationType && { relationType: model.relationType }),
          }),
        };
      }
      const result = menu.update(model.picker, message);
      return {
        model: { ...model, picker: result.model },
        commands: Command.mapMessages(result.commands ?? [], toPicker),
      };
    },
  });
