import {
  alert,
  button,
  Dialog,
  editIconPaths,
  field,
  input,
  ItemActionMenu,
  outlineIcon,
  plusIcon,
  sidebarClassNames,
} from "@orumai/ui";
import type { HtmlBuilder } from "foldkit/html";
import {
  baseBranchLimit,
  repositoryUrlLimit,
} from "./task-projects-contract.ts";
import * as Projects from "./task-projects.ts";
import { taskNavigationRow } from "./task-views-view.ts";
import { taskProjectPath, taskTitleLimit } from "./tasks-contract.ts";
import { type Message, toProjectMessage } from "./tasks.ts";

export const projectNavigation = (
  model: Projects.Model,
  selectedId: string | null,
  surface: Projects.Surface,
  h: HtmlBuilder<Message>,
) => {
  if (model.loadError)
    return alert(
      {
        message: "Could not load projects.",
        severity: "error",
        announcement: "status",
        action: button(
          {
            variant: "ghost",
            size: "sm",
            onClick: toProjectMessage(Projects.Message.Load()),
            children: ["Retry"],
          },
          h,
        ),
      },
      h,
    );
  if (!model.projects) return h.empty;
  const toMenu = (message: ItemActionMenu.Message) =>
    toProjectMessage(Projects.Message.GotMenu({ surface, message }));
  const items = [
    { action: "edit", label: "Edit", icon: outlineIcon(h, editIconPaths) },
  ] as const;
  return h.div(
    [h.Class("task-project-navigation")],
    [
      ...(model.projects.length
        ? [
            h.ul(
              [h.Class(sidebarClassNames.list), h.AriaLabel("Projects")],
              model.projects.map(({ id, name }) =>
                taskNavigationRow(
                  {
                    id,
                    name,
                    href: taskProjectPath(id),
                    current: id === selectedId,
                    menu: model.menus[surface],
                    items,
                    actions: Projects.menu,
                    toMenu,
                  },
                  h,
                ),
              ),
            ),
          ]
        : []),
      button(
        {
          variant: "ghost",
          size: "sm",
          dialogId: model.dialog.id,
          onClick: toProjectMessage(Projects.Message.OpenedCreate()),
          children: [plusIcon(h, "16"), "Add project"],
        },
        h,
      ),
    ],
  );
};

const fields = [
  { key: "name", label: "Project name", limit: taskTitleLimit },
  {
    key: "repositoryUrl",
    label: "Git repository URL",
    limit: repositoryUrlLimit,
  },
  { key: "baseBranch", label: "Base branch", limit: baseBranchLimit },
] as const;

export const projectDialog = (
  model: Projects.Model,
  h: HtmlBuilder<Message>,
) => {
  const { form } = model;
  const pending = model.save !== null;
  const close = toProjectMessage(
    Projects.Message.GotDialog({ message: Dialog.Message.RequestedClose() }),
  );
  return Dialog.view(
    {
      model: model.dialog,
      title: form?.editing ? "Edit project" : "Add project",
      showCloseButton: !pending,
      toParentMessage: (message) =>
        toProjectMessage(Projects.Message.GotDialog({ message })),
      content: (initialFocus) =>
        form
          ? h.form(
              [
                h.Class("task-project-form"),
                h.OnSubmit(toProjectMessage(Projects.Message.Submitted())),
              ],
              [
                ...fields.map(({ key, label, limit }) => {
                  const id = `task-project-${key}`;
                  const error = form.errors[key];
                  return h.div(
                    [h.Key(key)],
                    [
                      field(
                        label,
                        input<Message>(
                          [
                            ...(key === "name" ? initialFocus : []),
                            h.Id(id),
                            h.Type("text"),
                            h.Maxlength(limit),
                            h.Readonly(pending),
                            h.Value(form.fields[key]),
                            h.AriaInvalid(error !== null),
                            ...(error
                              ? [h.AriaDescribedBy(`${id}-error`)]
                              : []),
                            h.OnInput((value) =>
                              toProjectMessage(
                                Projects.Message.ChangedField({
                                  field: key,
                                  value,
                                }),
                              ),
                            ),
                          ],
                          h,
                        ),
                        h,
                      ),
                      ...(error
                        ? [
                            h.p(
                              [
                                h.Id(`${id}-error`),
                                h.Class("task-project-field-error"),
                                h.Role("alert"),
                              ],
                              [error],
                            ),
                          ]
                        : []),
                    ],
                  );
                }),
                alert(
                  {
                    message: form.error,
                    severity: "error",
                    announcement: "status",
                  },
                  h,
                ),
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
