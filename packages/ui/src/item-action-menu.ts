import { Html as BrowserHtml } from "effect/ui/html";
import { attribute } from "./view-attributes.ts";
import * as DropdownMenu from "./dropdown-menu.ts";
import { ellipsisIconPaths } from "./icons.ts";
import {
  createUpdate,
  initRow,
  Message,
  type Model,
  rowLinkId,
} from "./item-action-menu-state.ts";

type HtmlBuilder<Message> = BrowserHtml.H<Message>;

export {
  init,
  Message,
  Model,
  rowLinkId,
  rowMenuId,
  triggerId,
} from "./item-action-menu-state.ts";

export const rowAttributes = <ParentMessage>(h: HtmlBuilder<ParentMessage>) => [
  attribute("data-item-action-row", ""),
];

export const rowLinkAttributes = <ParentMessage>(
  id: string,
  key: string,
  h: HtmlBuilder<ParentMessage>,
) => [attribute("id", rowLinkId(id, key))];

export const create = <Action extends string>() => {
  const menu = DropdownMenu.create<Action>();
  return {
    update: createUpdate<Action>(),
    view: <ParentMessage>(
      props: {
        model: Model;
        rowKey: string;
        label: string;
        items: readonly DropdownMenu.Item<Action>[];
        alwaysShowTrigger?: boolean;
        triggerSize?: "icon" | "icon-xs";
        disabled?: boolean;
        toParentMessage: (message: Message) => ParentMessage;
      },
      h: HtmlBuilder<ParentMessage>,
    ) => {
      const { model, rowKey, toParentMessage } = props;
      const row =
        model.row?.key === rowKey ? model.row : initRow(model.id, rowKey);
      return menu.view(
        {
          model: row.menu,
          label: props.label,
          trigger: { iconPaths: ellipsisIconPaths },
          triggerSize: props.triggerSize ?? "icon",
          rowLinkId: rowLinkId(model.id, rowKey),
          hideRowTrigger: !props.alwaysShowTrigger,
          placement: "bottom-end",
          disabled: props.disabled,
          items: props.items,
          toParentMessage: (message) =>
            toParentMessage(Message.GotMenu({ key: rowKey, message })),
        },
        h,
      );
    },
  };
};
