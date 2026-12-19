import { Html as BrowserHtml } from "effect/ui/html";
import type { View } from "effect/ui";
import { applyAttributes, key, attribute } from "@orumai/ui/view-attributes";
import {
  button,
  type DropdownMenu,
  editIconPaths,
  ItemActionMenu,
  listFilterIconPaths,
  outlineIcon,
  plusIcon,
  sidebarClassNames,
  sidebarRow,
  trashIconPaths,
} from "@orumai/ui";
type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

export const viewNavigationRow = <Action extends string, ParentMessage>(
  {
    id,
    name,
    subtitle,
    href,
    icon,
    current,
    menu,
    items,
    actions,
    toMenu,
    keepActionVisible,
  }: {
    id: string;
    name: string;
    subtitle?: string;
    href: string;
    icon?: Html;
    current: boolean;
    menu: ItemActionMenu.Model;
    items: readonly DropdownMenu.Item<Action>[];
    actions: ReturnType<typeof ItemActionMenu.create<Action>>;
    toMenu: (message: ItemActionMenu.Message) => ParentMessage;
    keepActionVisible: boolean;
  },
  h: HtmlBuilder<ParentMessage>,
) =>
  applyAttributes(h.li, [key(id), ...ItemActionMenu.rowAttributes(h)]).children(
    [
      sidebarRow(
        {
          href,
          label: name,
          subtitle,
          icon,
          current: current ? "true" : undefined,
          linkAttributes: ItemActionMenu.rowLinkAttributes(menu.id, id, h),
          keepActionVisible,
          action: items.length
            ? actions.view(
                {
                  model: menu,
                  rowKey: id,
                  label: `More options for ${name}`,
                  items,
                  alwaysShowTrigger: true,
                  triggerSize: "icon-xs",
                  toParentMessage: toMenu,
                },
                h,
              )
            : undefined,
        },
        h,
      ),
    ],
  );

export const addSavedViewButton = <Message>(
  {
    id,
    disabled,
    onClick,
    label = "Add saved view",
  }: { id: string; disabled: boolean; onClick: Message; label?: string },
  h: HtmlBuilder<Message>,
) =>
  button(
    {
      variant: "ghost",
      size: "icon-xs",
      ariaLabel: label,
      disabled,
      attributes: [attribute("id", id), attribute("title", label)],
      onClick,
      children: [plusIcon(h, "14")],
    },
    h,
  );

export const savedViewRows = <Message>(
  {
    menu,
    actions,
    surface,
    rows,
  }: {
    menu: ItemActionMenu.Model;
    actions: ReturnType<typeof ItemActionMenu.create<"edit" | "delete">>;
    surface: "sidebar" | "sheet";
    rows: readonly {
      id: string;
      name: string;
      subtitle?: string;
      href: string;
      current: boolean;
      disabled: boolean;
      readOnly?: boolean;
      toMenu: (message: ItemActionMenu.Message) => Message;
    }[];
  },
  h: HtmlBuilder<Message>,
) =>
  rows.length
    ? h.ul.class(sidebarClassNames.list).children(
        rows.map(({ disabled, readOnly, ...row }) =>
          viewNavigationRow(
            {
              ...row,
              icon: outlineIcon(h, listFilterIconPaths),
              menu,
              items: readOnly
                ? []
                : [
                    {
                      action: "edit",
                      label: "Edit",
                      iconPaths: editIconPaths,
                      disabled,
                    },
                    {
                      action: "delete",
                      label: "Delete",
                      iconPaths: trashIconPaths,
                      destructive: true,
                      disabled,
                    },
                  ],
              actions,
              keepActionVisible: surface === "sheet",
            },
            h,
          ),
        ),
      )
    : null;

export const savedViewActions = <Message>(
  {
    disabled,
    saving,
    save,
    cancel,
  }: {
    disabled: boolean;
    saving: boolean;
    save?: Message;
    cancel: Message;
  },
  h: HtmlBuilder<Message>,
) => [
  ...(save === undefined
    ? []
    : [
        button(
          {
            variant: "ghost",
            size: "sm",
            disabled,
            focusableWhenDisabled: true,
            onClick: save,
            children: [saving ? "Saving…" : "Save"],
          },
          h,
        ),
      ]),
  button(
    {
      variant: "ghost",
      size: "sm",
      disabled,
      onClick: cancel,
      children: ["Cancel"],
    },
    h,
  ),
];
