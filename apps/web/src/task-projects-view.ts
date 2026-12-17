import {
  alert,
  button,
  Dialog,
  editIconPaths,
  field,
  hashIconPaths,
  input,
  ItemActionMenu,
  outlineIcon,
  plusIcon,
  sidebarClassNames,
  squareChartGanttIconPaths,
  textarea,
} from "@orumai/ui";
import type { HtmlBuilder } from "foldkit/html";
import { chatConversationPath } from "./chat-contract.ts";
import { runnerRepositoryName } from "./project-chat-contract.ts";
import {
  baseBranchLimit,
  projectDescriptionLimit,
  repositoryUrlLimit,
} from "./task-projects-contract.ts";
import * as Projects from "./task-projects.ts";
import { taskProjectPath, taskTitleLimit } from "./tasks-contract.ts";
import { viewNavigationRow } from "./view-navigation.ts";

export const createProjectButton = <Message>(
  model: Projects.Model,
  toProjectMessage: (message: Projects.Message) => Message,
  h: HtmlBuilder<Message>,
) =>
  button(
    {
      variant: "ghost",
      size: "icon-xs",
      ariaLabel: "Add project",
      attributes: [h.Title("Add project")],
      disabled: model.projects === null || model.loadError,
      dialogId: model.dialog.id,
      onClick: toProjectMessage(Projects.Message.OpenedCreate()),
      children: [plusIcon(h, "14")],
    },
    h,
  );

export const projectNavigation = <Message>(
  model: Projects.Model,
  selectedId: string | null,
  surface: Projects.Surface,
  toProjectMessage: (message: Projects.Message) => Message,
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
            onClick: toProjectMessage(
              Projects.Message.Load({ refresh: false }),
            ),
            children: ["Retry"],
          },
          h,
        ),
      },
      h,
    );
  const inChat = surface === "chat";
  const projects = inChat
    ? model.projects?.filter(({ repositoryUrl }) =>
        runnerRepositoryName(repositoryUrl),
      )
    : model.projects;
  if (!projects?.length) return h.empty;
  const projectPath = inChat ? chatConversationPath : taskProjectPath;
  const toMenu = (message: ItemActionMenu.Message) =>
    toProjectMessage(Projects.Message.GotMenu({ surface, message }));
  const items = [
    { action: "edit", label: "Edit", iconPaths: editIconPaths },
  ] as const;
  return h.ul(
    [h.Class(sidebarClassNames.list), h.AriaLabel("Projects")],
    projects.map(({ id, name }) =>
      viewNavigationRow(
        {
          id,
          name,
          href: projectPath(id),
          icon: outlineIcon(
            h,
            inChat ? hashIconPaths : squareChartGanttIconPaths,
          ),
          current: id === selectedId,
          menu: model.menus[surface],
          items,
          actions: Projects.menu,
          toMenu,
          keepActionVisible: surface === "sheet",
        },
        h,
      ),
    ),
  );
};

const fields = [
  { key: "name", label: "Project name", limit: taskTitleLimit },
  {
    key: "description",
    label: "Description (optional)",
    limit: projectDescriptionLimit,
  },
  {
    key: "repositoryUrl",
    label: "Git repository URL",
    limit: repositoryUrlLimit,
  },
  { key: "baseBranch", label: "Base branch", limit: baseBranchLimit },
] as const;

export const projectDialog = <Message>(
  model: Projects.Model,
  toProjectMessage: (message: Projects.Message) => Message,
  h: HtmlBuilder<Message>,
  configureRepository = true,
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
      pending,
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
                ...fields
                  .filter(
                    ({ key }) =>
                      configureRepository ||
                      key === "name" ||
                      key === "description",
                  )
                  .map(({ key, label, limit }) => {
                    const id = `task-project-${key}`;
                    const error = form.errors[key];
                    const attributes = [
                      h.Id(id),
                      h.Maxlength(limit),
                      h.Readonly(pending),
                      h.Value(form.fields[key]),
                      h.AriaInvalid(error !== null),
                      ...(error ? [h.AriaDescribedBy(`${id}-error`)] : []),
                      h.OnInput((value) =>
                        toProjectMessage(
                          Projects.Message.ChangedField({ field: key, value }),
                        ),
                      ),
                    ];
                    return h.div(
                      [h.Key(key)],
                      [
                        field(
                          label,
                          key === "description"
                            ? textarea<Message>([...attributes, h.Rows(3)], h)
                            : input<Message>(
                                [
                                  ...(key === "name" ? initialFocus : []),
                                  h.Type("text"),
                                  ...attributes,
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
