import { Schema } from "effect";
import type { Update } from "foldkit";
import { defineMessageUnion } from "foldkit/message";

export const Model = Schema.Struct({
  id: Schema.String,
  isOpen: Schema.Boolean,
});
export const Message = defineMessageUnion({
  Opened: {},
  Closed: { focusLeft: Schema.optionalKey(Schema.Boolean) },
  SelectedItem: { item: Schema.String },
});
export const init = ({ id }: { id: string }): typeof Model.Type => ({
  id,
  isOpen: false,
});
export const buttonId = (id: string) => `${id}-button`;

export const createUpdate =
  <Action extends string>() =>
  (
    model: typeof Model.Type,
    message: typeof Message.Type,
  ): Update.ReturnWithOutMessage<
    typeof Model.Type,
    typeof Message.Type,
    { value: Action }
  > => {
    if (message._tag === "SelectedItem")
      return {
        model: { ...model, isOpen: false },
        outMessage: { value: message.item as Action },
      };
    const isOpen = message._tag === "Opened";
    return { model: model.isOpen === isOpen ? model : { ...model, isOpen } };
  };
