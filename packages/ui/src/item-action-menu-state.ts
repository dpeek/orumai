import { Schema } from "effect";
import type * as Update from "./update-result.ts";
import { UiSchema as MessageSchema } from "effect/ui";
import * as DropdownMenu from "./dropdown-menu-state.ts";

export const Model = Schema.Struct({
  id: Schema.String,
  row: Schema.NullOr(
    Schema.Struct({ key: Schema.String, menu: DropdownMenu.Model }),
  ),
});
export type Model = typeof Model.Type;
export const init = (id: string): Model => ({ id, row: null });

export const Message = MessageSchema.TaggedEnum({
  GotMenu: { key: Schema.String, message: DropdownMenu.Message },
});
export type Message = typeof Message.Type;

export const rowMenuId = (id: string, key: string) =>
  `${id}-${encodeURIComponent(key)}`;
export const triggerId = (id: string, key: string) =>
  DropdownMenu.buttonId(rowMenuId(id, key));
export const rowLinkId = (id: string, key: string) =>
  `${rowMenuId(id, key)}-row-link`;

export const initRow = (id: string, key: string) => ({
  key,
  menu: DropdownMenu.init({ id: rowMenuId(id, key) }),
});

export const createUpdate = <Action extends string>() => {
  const updateMenu = DropdownMenu.createUpdate<Action>();
  return (
    model: Model,
    { key, message }: Message,
  ): Update.ReturnWithOutMessage<
    Model,
    Message,
    { key: string; action: Action }
  > => {
    const row = model.row?.key === key ? model.row : null;
    if (!row && message._tag !== "Opened") return { model };
    const result = updateMenu((row ?? initRow(model.id, key)).menu, message);
    return {
      model: { ...model, row: { key, menu: result.model } },
      ...(result.outMessage && {
        outMessage: { key, action: result.outMessage.value },
      }),
    };
  };
};
