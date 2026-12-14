import { Schema } from "effect";
import { defineMessageUnion } from "foldkit/message";
import type * as Update from "foldkit/update";

export const Model = Schema.Struct({
  id: Schema.String,
  isOpen: Schema.Boolean,
});
type Model = typeof Model.Type;

export const Message = defineMessageUnion({
  RequestedOpen: {},
  RequestedClose: {},
  CompletedCloseDialog: {},
  Unmounted: {},
});
type Message = typeof Message.Type;

export const init = ({ id }: { id: string }): Model => ({ id, isOpen: false });

export const update = (
  model: Model,
  message: Message,
): Update.Return<Model, Message> =>
  Message.match(message, {
    RequestedOpen: () => ({
      model: model.isOpen ? model : { ...model, isOpen: true },
    }),
    RequestedClose: () => ({
      model: model.isOpen ? { ...model, isOpen: false } : model,
    }),
    CompletedCloseDialog: () => ({ model }),
    Unmounted: () => ({
      model: model.isOpen ? { ...model, isOpen: false } : model,
    }),
  });
