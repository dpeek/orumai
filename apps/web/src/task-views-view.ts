import {
  alert,
  button,
  Dialog,
  DropdownMenu,
  editIconPaths,
  field,
  input,
  ItemActionMenu,
  outlineIcon,
  plusIcon,
  sidebarClassNames,
  sidebarItemClassName,
  sidebarLabel,
  trashIconPaths,
} from "@orumai/ui";
import type { Html, HtmlBuilder } from "foldkit/html";
import { taskTitleLimit, taskViewPath } from "./tasks-contract.ts";
import * as Views from "./task-views.ts";
import { type Message, toViewMessage } from "./tasks.ts";

export const taskNavigationRow = <Action extends string, ParentMessage>(
  {
    id,
    name,
    href,
    icon,
    current,
    menu,
    items,
    actions,
    toMenu,
  }: {
    id: string;
    name: string;
    href: string;
    icon?: Html;
    current: boolean;
    menu: ItemActionMenu.Model;
    items: readonly DropdownMenu.Item<Action>[];
    actions: ReturnType<typeof ItemActionMenu.create<Action>>;
    toMenu: (message: ItemActionMenu.Message) => ParentMessage;
  },
  h: HtmlBuilder<ParentMessage>,
) =>
  h.li(
    [
      h.Key(id),
      h.Class(`task-saved-view ${sidebarClassNames.rowWithAction}`),
      ...ItemActionMenu.rowAttributes(id, toMenu, h),
    ],
    [
      h.a(
        [
          ...ItemActionMenu.rowLinkAttributes(menu.id, id, items, toMenu, h),
          h.Class(sidebarItemClassName(current)),
          h.DataAttribute("slot", "navigation-link"),
          h.Href(href),
          h.Title(name),
          ...(current ? [h.AriaCurrent("true")] : []),
        ],
        [sidebarLabel({ label: name, icon }, h)],
      ),
      h.div(
        [h.Class("task-saved-view-more")],
        [
          actions.view(
            {
              model: menu,
              rowKey: id,
              label: `More options for ${name}`,
              items,
              alwaysShowTrigger: true,
              compactTrigger: true,
              toParentMessage: toMenu,
            },
            h,
          ),
        ],
      ),
    ],
  );

export const createTaskViewButton = (
  model: Views.Model,
  surface: Views.Surface,
  h: HtmlBuilder<Message>,
) =>
  button(
    {
      variant: "ghost",
      size: "icon-sm",
      ariaLabel: "Add saved view",
      disabled: model.views === null || Views.isCreating(model),
      attributes: [
        h.Id(Views.createTaskViewId(surface)),
        h.Title("Add saved view"),
      ],
      onClick: toViewMessage(Views.Message.Create()),
      children: [plusIcon(h, "16")],
    },
    h,
  );

export const savedTaskViewItems = (
  model: Views.Model,
  selectedId: string | null,
  surface: Views.Surface,
  h: HtmlBuilder<Message>,
) => {
  const menu = model.menus[surface];
  const toMenu = (message: ItemActionMenu.Message) =>
    toViewMessage(Views.Message.GotMenu({ surface, message }));
  if (model.loadError)
    return alert(
      {
        message: "Could not load saved views.",
        severity: "error",
        announcement: "status",
        action: button(
          {
            variant: "ghost",
            size: "sm",
            onClick: toViewMessage(Views.Message.Load()),
            children: ["Retry"],
          },
          h,
        ),
      },
      h,
    );
  if (!model.views?.length) return h.empty;
  return h.ul(
    [h.Class(sidebarClassNames.list)],
    model.views.map(({ id, name }) => {
      const current = id === selectedId;
      const disabled = model.writes[id] !== undefined;
      const items = [
        {
          action: "edit",
          label: "Edit",
          icon: outlineIcon(h, editIconPaths),
          disabled,
        },
        {
          action: "delete",
          label: "Delete",
          icon: outlineIcon(h, trashIconPaths),
          disabled,
          destructive: true,
        },
      ] as const;
      return taskNavigationRow(
        {
          id,
          name,
          href: taskViewPath(id),
          current,
          menu,
          items,
          actions: Views.menu,
          toMenu,
        },
        h,
      );
    }),
  );
};

export const renameTaskViewDialog = (
  model: Views.Model,
  h: HtmlBuilder<Message>,
) => {
  const rename = model.rename;
  const pending = rename !== null && model.writes[rename.id] !== undefined;
  const close = toViewMessage(
    Views.Message.GotDialog({ message: Dialog.Message.RequestedClose() }),
  );
  return Dialog.view(
    {
      model: model.dialog,
      title: "Rename view",
      showCloseButton: !pending,
      toParentMessage: (message) =>
        toViewMessage(Views.Message.GotDialog({ message })),
      content: (initialFocus) =>
        rename
          ? h.form(
              [h.OnSubmit(toViewMessage(Views.Message.SubmittedName()))],
              [
                field(
                  "View name",
                  input<Message>(
                    [
                      ...initialFocus,
                      h.Id("rename-task-view-name"),
                      h.Type("text"),
                      h.Required(true),
                      h.Maxlength(taskTitleLimit),
                      h.Readonly(pending),
                      h.Value(rename.name),
                      h.AriaInvalid(rename.error !== null),
                      ...(rename.error
                        ? [h.AriaDescribedBy("rename-task-view-error")]
                        : []),
                      h.OnInput((name) =>
                        toViewMessage(Views.Message.ChangedName({ name })),
                      ),
                    ],
                    h,
                  ),
                  h,
                ),
                ...(rename.error
                  ? [
                      h.p(
                        [h.Id("rename-task-view-error"), h.Role("alert")],
                        [rename.error],
                      ),
                    ]
                  : []),
                Dialog.footer(
                  [
                    button(
                      {
                        variant: "ghost",
                        onClick: close,
                        disabled: pending,
                        children: ["Cancel"],
                      },
                      h,
                    ),
                    button(
                      {
                        type: "submit",
                        disabled: pending,
                        focusableWhenDisabled: true,
                        children: [pending ? "Saving…" : "Save"],
                      },
                      h,
                    ),
                  ],
                  h,
                ),
              ],
            )
          : h.empty,
    },
    h,
  );
};
