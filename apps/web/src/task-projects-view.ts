import { Html as BrowserHtml } from "effect/ui/html";
import { attribute } from "@orumai/ui/view-attributes";
import {
  alert,
  button,
  Dialog,
  editIconPaths,
  hashIconPaths,
  ItemActionMenu,
  outlineIcon,
  plusIcon,
  sidebarClassNames,
  squareChartGanttIconPaths,
} from "@orumai/ui";
import { chatConversationPath } from "./chat-route.ts";
import { runnerRepositoryName } from "./project-chat-contract.ts";
import { projectForm } from "./project-detail.ts";
import * as Projects from "./task-projects.ts";
import { taskProjectPath } from "./tasks-contract.ts";
import { viewNavigationRow } from "./view-navigation.ts";

type HtmlBuilder<Message> = BrowserHtml.H<Message>;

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
      attributes: [attribute("title", "Add project")],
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
  if (!projects?.length) return null;
  const projectPath = inChat ? chatConversationPath : taskProjectPath;
  const toMenu = (message: ItemActionMenu.Message) =>
    toProjectMessage(Projects.Message.GotMenu({ surface, message }));
  const items = [
    { action: "edit", label: "Edit", iconPaths: editIconPaths },
  ] as const;
  return h.ul
    .class(sidebarClassNames.list)
    .attr("aria-label", "Projects")
    .children(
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

export const projectDialog = <Message>(
  model: Projects.Model,
  toProjectMessage: (message: Projects.Message) => Message,
  h: HtmlBuilder<Message>,
  configureRepository = true,
) => {
  const { form } = model;
  const pending = model.save !== null;
  return Dialog.view(
    {
      model: model.dialog,
      title: form?.editing ? "Edit project" : "Add project",
      pending,
      showCloseButton: !pending,
      toParentMessage: (message) =>
        toProjectMessage(Projects.Message.GotDialog({ message })),
      content: () =>
        projectForm(model, configureRepository, h, toProjectMessage),
    },
    h,
  );
};
