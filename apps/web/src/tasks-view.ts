import { Html as BrowserHtml } from "effect/ui/html";
import type { View } from "effect/ui";
import { attribute, key, onMount } from "@orumai/ui/view-attributes";
import { workspaceProjectTasks } from "./collection-view.ts";
import type { WorkspaceItemRef } from "./search-contract.ts";
import {
  taskListRows,
  type TaskList as WorkspaceTaskList,
} from "./task-list-workspaces.ts";
import {
  alert,
  button,
  detailSection,
  trashIconPaths,
  Dialog,
  navigationDrawer,
  outlineIcon,
  visuallyHiddenStatus,
} from "@orumai/ui";
import {
  detailMore,
  detailProvenance,
  itemDetail,
  itemDetailNavigation,
  itemDetailToolbar,
  type DetailChrome,
  type ItemDetailInputs,
} from "./item-detail.ts";
import * as TaskBrowse from "./task-browse-view.ts";
import { taskListLabels } from "./task-browse-view.ts";
import { taskListPath, taskProjectPath } from "./tasks-contract.ts";
import { taskFilterCount } from "./tasks-filters.ts";
import { projectDialog } from "./task-projects-view.ts";
import { renameTaskViewDialog } from "./task-views-view.ts";
import {
  currentListPath,
  Message,
  selectedTask,
  selectedProject,
  toProjectMessage,
  selectedView,
  toFolderSheetMessage,
  type Model,
} from "./tasks.ts";
import { projectDetail } from "./project-detail.ts";
import * as Projects from "./task-projects.ts";
import {
  type ScreenSwitcherInputs,
  screenHeader,
  isWorkspaceSplit,
  WatchWorkspaceWidth,
  workspace,
  workspaceLayoutButton,
} from "./workspace.ts";
import type { ViewInputs } from "./task-properties-view.ts";
import {
  deleteTaskDialog,
  detailDocument,
  taskEditStatus,
  type TaskDocumentInputs,
} from "./task-editor-view.ts";

type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

export type NativeListInputs = {
  scope: WorkspaceTaskList;
  workspaceLabel?: string;
  privateMembers?: ReadonlySet<string>;
  scopedSelection?: WorkspaceItemRef;
  scopedBody?: (chrome: DetailChrome) => Html;
  scopedFeedback: () => readonly Html[];
  results: (model: Model, props: TaskBrowse.ListInputs) => Html;
};

const loadingViews = ({ savedViews }: Model) =>
  !!savedViews.load || (!savedViews.catalog && !savedViews.loadError);

const projectUnavailable = (h: HtmlBuilder<Message>) =>
  alert(
    {
      message: "Could not load this project.",
      severity: "error",
      announcement: "status",
      action: button(
        {
          variant: "outline",
          size: "sm",
          onClick: toProjectMessage(Projects.Message.Load({ refresh: true })),
          children: ["Retry"],
        },
        h,
      ),
    },
    h,
  );

export const projectDetailView = (
  model: Model,
  {
    id,
    navigation,
    workspaceLabel,
    related,
    href,
  }: ItemDetailInputs &
    DetailChrome & {
      id: string;
      href?: (id: string) => string;
    },
  h: HtmlBuilder<Message>,
) => {
  const project = Projects.find(model.projects, id);
  if (!project)
    return itemDetail(
      {
        id,
        kind: "project",
        toolbar: itemDetailToolbar(
          "project",
          { navigation: navigation?.() },
          h,
        ),
        body: {
          status: Projects.loading(model.projects)
            ? h.p.attr("role", "status").children(["Loading project…"])
            : projectUnavailable(h),
        },
      },
      h,
    );
  return projectDetail(
    model,
    project,
    {
      related,
      href,
      navigation,
      workspaceLabel,
      viewTasksHref:
        model.source?.initial === false
          ? workspaceProjectTasks({ workspaceId: model.source.workspaceId, id })
          : taskProjectPath(id),
      dialog: projectDialog(
        model.projects,
        toProjectMessage,
        h,
        model.source?.owner !== false,
      ),
    },
    h,
  );
};

const taskList = (
  model: Model,
  viewInputs: ViewInputs &
    NativeListInputs &
    ItemDetailInputs & { itemSyncFailed: boolean },
  controls: readonly Html[],
  h: HtmlBuilder<Message>,
) => {
  const {
    workspaces,
    loading: loadingSources,
    unavailable: missing,
  } = viewInputs.scope;
  const hasInitial = workspaces.some(({ initial }) => initial);
  const hasTasks = workspaces.some(({ tasks }) => tasks.index?.tasks.length);
  const view = selectedView(model);
  const project = selectedProject(model);
  const embedded =
    project &&
    !isWorkspaceSplit(model.layout) &&
    !model.selectedId &&
    !viewInputs.scopedSelection;
  const waitingForView =
    (model.viewId !== null && !view) || (model.projectId !== null && !project);
  const tasks = waitingForView
    ? []
    : taskListRows(model, workspaces, viewInputs.privateMembers);
  const label = project?.name ?? view?.name ?? taskListLabels[model.list];
  const usesRelationships = !!(
    model.filters.dependencyState || model.filters.relatedTo
  );
  const waitingForRelationships =
    usesRelationships &&
    hasInitial &&
    !model.filters.relatedWorkspaceId &&
    model.dependencyEdges === null;
  const loading =
    loadingSources ||
    (waitingForRelationships && !viewInputs.itemSyncFailed) ||
    (waitingForView &&
      (model.projectId
        ? Projects.loading(model.projects)
        : loadingViews(model))) ||
    (hasInitial && !model.index && !model.error);
  const canClear =
    !!viewInputs.privateMembers ||
    ((!!project || hasTasks) && taskFilterCount(model.filters) > 0);
  const emptyTitle =
    waitingForView ||
    tasks.length ||
    loading ||
    missing.length ||
    (hasInitial && !model.index)
      ? null
      : waitingForRelationships
        ? "Task relationships are unavailable"
        : viewInputs.privateMembers ||
            (model.filters.relatedTo && !model.filters.relationType)
          ? "No matching related tasks"
          : canClear
            ? "No tasks match these filters"
            : project
              ? "No active tasks"
              : "No tasks yet";
  const table = viewInputs.results(model, {
    rows: tasks,
    selection: viewInputs.scopedSelection ?? null,
    label,
    loading: Boolean(loading),
    embedded: Boolean(embedded),
    emptyTitle,
    canClear,
    staleRelationships:
      usesRelationships &&
      hasInitial &&
      !model.filters.relatedWorkspaceId &&
      viewInputs.itemSyncFailed &&
      !waitingForRelationships,
  });
  const unavailable =
    model.projectId && !project && !Projects.loading(model.projects);
  return h.section
    .class("workspace-list task-list")
    .attr("aria-label", embedded ? "Project" : "Task list")
    .attr(
      "inert",
      !isWorkspaceSplit(model.layout) &&
        !!(model.selectedId || viewInputs.scopedSelection)
        ? ""
        : undefined,
    )
    .attr("tabindex", String(-1))
    .children([
      unavailable
        ? projectUnavailable(h)
        : embedded
          ? projectDetail(
              model,
              project,
              {
                tasks: detailSection(
                  {
                    title: "Active tasks",
                    count: model.index ? tasks.length : undefined,
                    actions: controls,
                    content: [table],
                  },
                  h,
                ),
                related: viewInputs.related,
                navigation: () =>
                  itemDetailNavigation(
                    {
                      href: taskListPath("all"),
                      label: "Back to all tasks",
                    },
                    h,
                  ),
              },
              h,
            )
          : table,
    ]);
};

const retryTasksButton = (h: HtmlBuilder<Message>) =>
  button(
    {
      variant: "outline",
      size: "sm",
      onClick: Message.Retried(),
      children: ["Retry"],
    },
    h,
  );

type TaskDetailInputs = ItemDetailInputs & {
  dependencies: (id: string) => Html;
};

const taskDetail = (
  id: string,
  model: Model,
  viewInputs: TaskDocumentInputs & TaskDetailInputs & DetailChrome,
  h: HtmlBuilder<Message>,
) => {
  const task = selectedTask(model);
  const busy = !model.index && !model.error;
  return itemDetail(
    {
      id,
      kind: "task",
      toolbar: itemDetailToolbar(
        "task",
        {
          navigation: viewInputs.navigation?.(),
          more:
            task &&
            detailMore(
              "task-detail-more",
              [
                {
                  label: "Delete task",
                  destructive: true,
                  iconPaths: trashIconPaths,
                  disabled: model.request !== null,
                  message: Message.RequestedDelete(),
                },
              ],
              h,
            ),
        },
        h,
      ),
      feedback: taskEditStatus(model, h, {
        showLoadError: true,
        retryLoad: true,
      }),
      body: task
        ? {
            sections: [
              detailProvenance(viewInputs.workspaceLabel, h),
              detailDocument(
                model,
                task,
                viewInputs,
                viewInputs.dependencies(task.id),
                h,
              ),
            ],
            related: viewInputs.related,
          }
        : {
            status: h.p
              .attr("role", model.error || busy ? undefined : "status")
              .children([
                !model.index
                  ? busy
                    ? "Loading task…"
                    : "Task details are unavailable."
                  : "Task not found.",
              ]),
          },
      dialog: deleteTaskDialog(model, h),
    },
    h,
  );
};

export const nativeTaskFeedback = (model: Model, h: HtmlBuilder<Message>) =>
  taskEditStatus(model, h, { showLoadError: true });

export const detailView = (
  model: Model,
  viewInputs: TaskDocumentInputs & TaskDetailInputs & DetailChrome,
  h: HtmlBuilder<Message>,
) =>
  model.selectedId ? taskDetail(model.selectedId, model, viewInputs, h) : null;

export const view = function tasksView(
  model: Model,
  viewInputs: TaskDocumentInputs &
    NativeListInputs &
    TaskDetailInputs &
    ScreenSwitcherInputs & {
      itemSyncFailed: boolean;
      relationFilter: () => Html;
    },
  h: HtmlBuilder<Message>,
) {
  const { screenSwitcher, scope, scopedSelection, scopedBody } = viewInputs;
  const { selectedId, folderSheet, list, savedViews } = model;
  const drawerTriggerId = `${folderSheet.id}-button`;
  const split = isWorkspaceSplit(model.layout);
  const taskSelected = selectedId !== null || !!scopedSelection;
  const listVisible = !taskSelected || split;
  const hasInitial = scope.workspaces.some(({ initial }) => initial);
  const project = selectedProject(model);
  const embedded = project && !split;
  const label =
    project?.name ??
    selectedView(model)?.name ??
    (model.projectId
      ? "Project"
      : model.viewId
        ? "Saved view"
        : taskListLabels[list]);
  const showInitialStatus = hasInitial || !!selectedId;
  const loadStatus =
    (scope.loading &&
      !scope.workspaces.some(({ tasks }) => tasks.index?.tasks.length)) ||
    (hasInitial && !model.index && !model.error && !model.creation)
      ? "Loading tasks…"
      : null;
  // The load error stays visible after Add task closes, without announcing again.
  const loadErrorInDialog =
    (!model.index && model.creation) || model.error?.announcedInCreation;
  const editStatus = [
    ...(showInitialStatus && !selectedId ? [taskEditStatus(model, h)] : []),
    ...viewInputs.scopedFeedback(),
  ];
  const navigation = () =>
    itemDetailNavigation(
      {
        split,
        href: currentListPath(model),
        label: `Back to ${label}`,
      },
      h,
    );
  const controls =
    listVisible &&
    (model.viewId === null || selectedView(model)) &&
    (model.projectId === null || project)
      ? [
          TaskBrowse.filterControl(
            model,
            scope,
            !!viewInputs.privateMembers,
            h,
            (message) => message,
          ),
          viewInputs.relationFilter(),
          TaskBrowse.sortControl(model, h, (message) => message),
          viewInputs.privateMembers
            ? null
            : TaskBrowse.saveViewControl(model, h, (message) => message),
        ]
      : undefined;
  const chrome = { navigation, workspaceLabel: viewInputs.workspaceLabel };
  const detail = scopedBody
    ? scopedBody(chrome)
    : selectedId
      ? taskDetail(selectedId, model, { ...viewInputs, ...chrome }, h)
      : project && split
        ? projectDetail(
            model,
            project,
            {
              related: viewInputs.related,
              navigation: () =>
                itemDetailNavigation(
                  {
                    split,
                    href: taskListPath("all"),
                    label: "Back to all tasks",
                  },
                  h,
                ),
            },
            h,
          )
        : undefined;
  return workspace(
    {
      className: "tasks-workspace",
      attributes: [key("tasks-workspace"), onMount(WatchWorkspaceWidth())],
      layout: split ? "split" : "stacked",
      header:
        listVisible && !embedded
          ? screenHeader(
              {
                screenSwitcher,
                title: project && !selectedId ? "Active tasks" : label,
                navigation: [
                  h.div.class("workspace-drawer-trigger").children([
                    button(
                      {
                        variant: "ghost",
                        size: "icon-sm",
                        ariaLabel: "Task navigation",
                        attributes: [
                          attribute("id", drawerTriggerId),
                          attribute("aria-expanded", folderSheet.isOpen),
                        ],
                        dialogId: folderSheet.id,
                        onClick: toFolderSheetMessage(
                          Dialog.Message.RequestedOpen(),
                        ),
                        children: [outlineIcon(h, ["M4 6h16M4 12h16M4 18h16"])],
                      },
                      h,
                    ),
                  ]),
                ],
                viewControls: embedded ? undefined : controls,
                endControls: [
                  workspaceLayoutButton(
                    model.layout,
                    Message.ToggledSplitView(),
                    h,
                  ),
                ],
                feedback: [
                  ...editStatus,
                  visuallyHiddenStatus(
                    model.projectId && Projects.loading(model.projects)
                      ? "Loading project…"
                      : model.viewId && loadingViews(model)
                        ? "Loading saved view…"
                        : loadStatus,
                    h,
                  ),
                  alert(
                    {
                      message: showInitialStatus
                        ? (model.error?.message ?? null)
                        : null,
                      severity: "error",
                      announcement: loadErrorInDialog ? "static" : "status",
                      action:
                        model.error && !model.index
                          ? retryTasksButton(h)
                          : undefined,
                    },
                    h,
                  ),
                ],
              },
              h,
            )
          : null,
      sidebar: {
        switcher: screenSwitcher,
        content: TaskBrowse.navigationView(
          model,
          "sidebar",
          hasInitial,
          h,
          (message) => message,
        ),
      },
      list: taskList(model, viewInputs, controls ?? [], h),
      hasSelection: taskSelected || (split && !!project),
      detail,
      sheet: navigationDrawer(
        {
          model: folderSheet,
          triggerId: drawerTriggerId,
          title: "Task navigation",
          content: TaskBrowse.navigationView(
            model,
            "sheet",
            hasInitial,
            h,
            (message) => message,
          ),
          toParentMessage: toFolderSheetMessage,
        },
        h,
      ),
      dialog: h.div.children([
        renameTaskViewDialog(savedViews, h),
        projectDialog(model.projects, toProjectMessage, h),
      ]),
    },
    h,
  );
};
