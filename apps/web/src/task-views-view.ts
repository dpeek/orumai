import {
  alert,
  button,
  Dialog,
  field,
  input,
  type ItemActionMenu,
} from "@orumai/ui";
import type { HtmlBuilder } from "foldkit/html";
import { taskTitleLimit, taskViewPath } from "./tasks-contract.ts";
import * as Views from "./task-views.ts";
import { type Message, toViewMessage } from "./tasks.ts";
import { addSavedViewButton, savedViewRows } from "./view-navigation.ts";

export const createTaskViewButton = (
  model: Views.Model,
  surface: Views.Surface,
  h: HtmlBuilder<Message>,
) =>
  addSavedViewButton(
    {
      id: Views.createTaskViewId(surface),
      disabled: model.catalog === null || Views.isCreating(model),
      onClick: toViewMessage(Views.Message.Create()),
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
  return savedViewRows(
    {
      menu,
      actions: Views.menu,
      surface,
      rows: Views.views(model).map(({ id, name }) => ({
        id,
        name,
        href: taskViewPath(id),
        current: id === selectedId,
        disabled: model.writes[id] !== undefined,
        toMenu,
      })),
    },
    h,
  );
};

export const renameTaskViewDialog = (
  model: Views.Model,
  h: HtmlBuilder<Message>,
) => {
  const rename = model.rename;
  const pending = rename !== null && model.writes[rename.view.id] !== undefined;
  const close = toViewMessage(
    Views.Message.GotDialog({ message: Dialog.Message.RequestedClose() }),
  );
  return Dialog.view(
    {
      model: model.dialog,
      title: "Rename view",
      pending,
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
