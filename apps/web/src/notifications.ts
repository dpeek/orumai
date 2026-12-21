import {
  defaultToastLimit,
  type ToastStackEntry,
  ToastVariant,
} from "@orumai/ui/toast-entry";
import { MailboxId } from "@orumai/core/mail-import";
import { Schema } from "effect";
import type * as Update from "./route-update.ts";
import { UiSchema as MessageSchema } from "effect/ui";
import { MailMessageId, TrashBatchId } from "./inbox-contract.ts";
import { TaskViewUndo } from "./task-views-contract.ts";
import { PersonId } from "./people-contract.ts";
import { ItemSource } from "./item-sync-contract.ts";

export const ContactUndo = Schema.Struct({
  id: PersonId,
  receipt: PersonId,
  name: Schema.String,
  source: Schema.optionalKey(ItemSource),
});
export const Action = MessageSchema.TaggedEnum({
  RetryBackgroundRefresh: {},
  RetryMailSearch: {},
  RestoreMail: {
    id: MailMessageId,
    subject: Schema.optional(Schema.String),
    batchId: Schema.optionalKey(TrashBatchId),
    mailboxId: Schema.optionalKey(MailboxId),
  },
  RestoreContact: ContactUndo.fields,
  RestoreTaskView: TaskViewUndo.fields,
  ReloadApp: {},
});
export type Action = typeof Action.Type;

const actionLabels: Record<Action["_tag"], string> = {
  RetryBackgroundRefresh: "Try again",
  RetryMailSearch: "Try again",
  RestoreMail: "Undo",
  RestoreContact: "Undo",
  RestoreTaskView: "Undo",
  ReloadApp: "Reload app",
};

// Features report accepted outcomes, without depending on the toast renderer.
export const Notification = Schema.Struct({
  key: Schema.String,
  variant: ToastVariant,
  title: Schema.String,
  description: Schema.optional(Schema.String),
  durationMs: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  action: Schema.optional(Action),
});
export type Notification = typeof Notification.Type;

const Entry = Schema.Struct({
  id: Schema.String,
  revision: Schema.Int,
  notification: Notification,
});

export const Model = Schema.Struct({
  generation: Schema.Int,
  entries: Schema.Array(Entry),
});
export type Model = typeof Model.Type;
export const init = (generation = 0): Model => ({ generation, entries: [] });

// Changing the generation makes events from a previous account harmless.
export const clear = (model: Model): Model => init(model.generation + 1);
export const Message = MessageSchema.TaggedEnum({
  Dismissed: { generation: Schema.Int, id: Schema.String },
  Activated: { generation: Schema.Int, id: Schema.String },
});
export type Message = typeof Message.Type;

export const toastEntries = (model: Model): ReadonlyArray<ToastStackEntry> =>
  model.entries.map(({ id, revision, notification }) => ({
    id,
    revision,
    title: notification.title,
    variant: notification.variant,
    ...(notification.description === undefined
      ? {}
      : { description: notification.description }),
    ...(notification.durationMs === undefined
      ? {}
      : { durationMs: notification.durationMs }),
    ...(notification.action
      ? { actionLabel: actionLabels[notification.action._tag] }
      : {}),
  }));

export const show = (model: Model, notification: Notification): Model => {
  const existing = model.entries.find(
    (entry) => entry.notification.key === notification.key,
  );
  const entries = existing
    ? model.entries.map((entry) =>
        entry === existing
          ? { ...entry, notification, revision: entry.revision + 1 }
          : entry,
      )
    : [
        ...model.entries,
        { id: crypto.randomUUID(), revision: 0, notification },
      ];
  return { ...model, entries };
};

// Successful visible changes silently retire any earlier failure or Undo.
export const dismiss = (model: Model, key: string): Model => {
  const entries = model.entries.filter(
    (entry) => entry.notification.key !== key,
  );
  return entries.length === model.entries.length
    ? model
    : { ...model, entries };
};

export const update = (
  model: Model,
  message: Message,
): Update.ReturnWithOutMessage<Model, Message, Action> => {
  if (message.generation !== model.generation) return { model };
  const index = model.entries.findIndex(({ id }) => id === message.id);
  const entry = model.entries[index];
  if (!entry) return { model };

  const dismissed = () => ({
    ...model,
    entries: model.entries.filter(({ id }) => id !== message.id),
  });
  if (message._tag === "Dismissed") return { model: dismissed() };

  const action = entry.notification.action;
  if (!action || index < model.entries.length - defaultToastLimit)
    return { model };

  // Keep the deployment toast available if the user cancels the reload.
  return {
    model: action._tag === "ReloadApp" ? model : dismissed(),
    outMessage: action,
  };
};
