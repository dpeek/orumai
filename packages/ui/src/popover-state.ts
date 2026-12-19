import { Schema } from "effect";
import { UiSchema as MessageSchema } from "effect/ui";
import type * as Update from "./update-result.ts";

export const Model = Schema.Struct({
  id: Schema.String,
  isOpen: Schema.Boolean,
  hasOpened: Schema.optionalKey(Schema.Boolean),
});

export const Message = MessageSchema.TaggedEnum({
  RequestedOpen: {},
  RequestedClose: {},
  BlurredPanel: {},
});

const OutMessage = MessageSchema.TaggedEnum({ Opened: {}, Closed: {} });

export const init = ({ id }: { id: string }): typeof Model.Type => ({
  id,
  isOpen: false,
});

export const update = (
  model: typeof Model.Type,
  message: typeof Message.Type,
): Update.ReturnWithOutMessage<
  typeof Model.Type,
  typeof Message.Type,
  typeof OutMessage.Type
> => {
  const isOpen = message._tag === "RequestedOpen";
  return isOpen === model.isOpen
    ? { model }
    : {
        model: { ...model, isOpen, hasOpened: true },
        outMessage: isOpen ? OutMessage.Opened() : OutMessage.Closed(),
      };
};

export const buttonId = (id: string) => `${id}-button`;
export const panelId = (id: string) => `${id}-panel`;
