import { workspaceProjectTasks } from "./collection-view.ts";
import type { WorkspaceItemRef } from "./search-contract.ts";
import {
  taskListRows,
  type TaskList as WorkspaceTaskList,
  type TaskRow,
} from "./task-list-workspaces.ts";
import {
  layerContentAttribute,
  alert,
  button,
  buttonClassName,
  detailSection,
  squareChartGanttIconPaths,
  Dialog,
  navigationDrawer,
  outlineIcon,
  visuallyHiddenStatus,
} from "@orumai/ui";
import { Submodel } from "foldkit";
import type { Html, HtmlBuilder } from "foldkit/html";
import { itemDetail, type ItemDetailInputs } from "./item-detail.ts";
import * as TaskBrowse from "./task-browse-view.ts";
import { taskListLabels } from "./task-browse-view.ts";
import { taskProjectPath } from "./tasks-contract.ts";
import { taskFilterCount } from "./tasks-filters.ts";
import * as Views from "./task-views.ts";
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
  screenHeaderBack,
  isWorkspaceSplit,
  WatchWorkspaceWidth,
  workspace,
  workspaceLayoutButton,
  workspaceSourceLabel,
} from "./workspace.ts";

import type { ViewInputs } from "./task-properties-view.ts";
import {
  deleteTaskDialog,
  detailDocument,
  taskDeleteAction,
  taskEditStatus,
  type TaskDocumentInputs,
} from "./task-editor-view.ts";

export type NativeListInputs = {
  scope: WorkspaceTaskList;
  privateMembers?: ReadonlySet<string>;
  scopedSelection?: WorkspaceItemRef;
  scopedBody?: () => Html;
  scopedAction?: () => Html;
  workspaceLabel?: string;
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

export const projectDetailView = Submodel.defineView<
  Model,
  Message,
  ItemDetailInputs & {
    id: string;
    navigation?: () => readonly Html[];
    href?: (id: string) => string;
  }
>((model, { id, navigation, related, href }, h) => {
  const project = Projects.find(model.projects, id);
  const header = screenHeader(
    {
      pane: "detail",
      navigation: navigation?.(),
      endControls: project
        ? [
            h.a(
              [
                h.Href(
                  model.source?.initial === false
                    ? workspaceProjectTasks({
                        workspaceId: model.source.workspaceId,
                        id,
                      })
                    : taskProjectPath(id),
                ),
                h.DataAttribute("slot", "button"),
                h.Class(buttonClassName({ variant: "quiet", size: "sm" })),
              ],
              ["View project tasks"],
            ),
          ]
        : undefined,
    },
    h,
  );
  if (!project)
    return itemDetail(
      {
        id,
        kind: "project",
        header,
        body: {
          status: Projects.loading(model.projects)
            ? h.p([h.Role("status")], ["Loading project…"])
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
      pane: {
        header,
        dialog: projectDialog(
          model.projects,
          toProjectMessage,
          h,
          model.source?.owner !== false,
        ),
      },
    },
    h,
  );
});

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
  const embedded = project && !isWorkspaceSplit(model.layout);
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
  return h.section(
    [
      h.Class("workspace-list task-list"),
      h.AriaLabel(embedded ? "Project" : "Task list"),
      h.Inert(
        !isWorkspaceSplit(model.layout) &&
          !!(model.selectedId || viewInputs.scopedSelection),
      ),
      h.Tabindex(-1),
    ],
    [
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
              },
              h,
            )
          : table,
    ],
  );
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
  viewInputs: TaskDocumentInputs & TaskDetailInputs,
  h: HtmlBuilder<Message>,
  header?: Html,
) => {
  const task = selectedTask(model);
  const busy = !model.index && !model.error;
  const dependencySlot = `task-dependencies-slot-${model.source?.workspaceId ?? "initial"}-${id}`;
  return itemDetail(
    {
      id,
      kind: "task",
      header,
      body: task
        ? {
            sections: [
              h.div(
                [h.Attribute("hidden", "")],
                [
                  h.div(
                    [
                      layerContentAttribute(h),
                      h.Id(dependencySlot),
                      h.Class("task-dependency-content"),
                    ],
                    [viewInputs.dependencies(task.id)],
                  ),
                ],
              ),
              detailDocument(model, task, viewInputs, dependencySlot, h),
            ],
            related: viewInputs.related,
          }
        : {
            status: h.p(model.error || busy ? [] : [h.Role("status")], [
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

// The native host owns the split/stacked header. Mount the same task editor
// and controls into its slots, routing their events to the selected workspace.
export const nativeTaskBody = Submodel.defineView<
  Model,
  Message,
  TaskDocumentInputs & TaskDetailInputs
>((model, inputs, h) =>
  model.selectedId ? taskDetail(model.selectedId, model, inputs, h) : h.empty,
);
export const nativeTaskAction = Submodel.defineView<Model, Message>(
  (model, h) => taskDeleteAction(model, h),
);
export const nativeTaskFeedback = Submodel.defineView<Model, Message>(
  (model, h) => taskEditStatus(model, h, { showLoadError: true }),
);

export const detailView = Submodel.defineView<
  Model,
  Message,
  TaskDocumentInputs & TaskDetailInputs & { navigation?: () => readonly Html[] }
>((model, viewInputs, h) =>
  model.selectedId
    ? taskDetail(
        model.selectedId,
        model,
        viewInputs,
        h,
        screenHeader(
          {
            pane: "detail",
            navigation: viewInputs.navigation?.(),
            endControls: [taskDeleteAction(model, h)],
            feedback: [
              taskEditStatus(model, h, {
                showLoadError: true,
                retryLoad: true,
              }),
            ],
          },
          h,
        ),
      )
    : h.empty,
);

export const view = Submodel.defineView(function tasksView(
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
  const { screenSwitcher, scope, scopedSelection, scopedBody, scopedAction } =
    viewInputs;
  const { selectedId, folderSheet, list, savedViews } = model;
  const drawerTriggerId = `${folderSheet.id}-button`;
  const split = isWorkspaceSplit(model.layout);
  const hasSelection = selectedId !== null || !!scopedSelection;
  const listVisible = !hasSelection || split;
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
    scope.loading ||
    (hasInitial && !model.index && !model.error && !model.creation)
      ? "Loading tasks…"
      : null;
  // The load error stays visible after Add task closes, without announcing again.
  const loadErrorInDialog =
    (!model.index && model.creation) || model.error?.announcedInCreation;
  const deleteAction = scopedAction?.() ?? taskDeleteAction(model, h);
  const editStatus = [
    ...(showInitialStatus ? [taskEditStatus(model, h)] : []),
    ...viewInputs.scopedFeedback(),
  ];
  const workspaceLabel = viewInputs.workspaceLabel
    ? h.span(
        [h.Class("detail-workspace-name"), h.Title(viewInputs.workspaceLabel)],
        [viewInputs.workspaceLabel],
      )
    : h.empty;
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
            ? h.empty
            : TaskBrowse.saveViewControl(model, h, (message) => message),
        ]
      : undefined;
  const projectLabel = h.span(
    [h.Class("project-label")],
    [outlineIcon(h, squareChartGanttIconPaths), "Project"],
  );
  const detail = scopedBody
    ? scopedBody()
    : selectedId
      ? taskDetail(selectedId, model, viewInputs, h)
      : project && split
        ? projectDetail(
            model,
            project,
            {
              related: viewInputs.related,
            },
            h,
          )
        : undefined;
  return workspace(
    {
      className: "tasks-workspace",
      attributes: [h.Key("tasks-workspace"), h.OnMount(WatchWorkspaceWidth())],
      layout: split ? "split" : "stacked",
      header: screenHeader(
        {
          screenSwitcher,
          title:
            listVisible && !embedded
              ? project && !selectedId
                ? "Active tasks"
                : label
              : undefined,
          controls:
            listVisible && embedded
              ? [projectLabel]
              : !listVisible
                ? [workspaceLabel]
                : undefined,
          navigation: [
            ...(!listVisible
              ? [
                  screenHeaderBack(
                    { href: currentListPath(model), label: `Back to ${label}` },
                    h,
                  ),
                ]
              : []),
            h.div(
              [h.Class("workspace-drawer-trigger")],
              [
                button(
                  {
                    variant: "ghost",
                    size: "icon-sm",
                    ariaLabel: "Task navigation",
                    attributes: [
                      h.Id(drawerTriggerId),
                      h.AriaExpanded(folderSheet.isOpen),
                    ],
                    dialogId: folderSheet.id,
                    onClick: toFolderSheetMessage(
                      Dialog.Message.RequestedOpen(),
                    ),
                    children: [outlineIcon(h, ["M4 6h16M4 12h16M4 18h16"])],
                  },
                  h,
                ),
              ],
            ),
          ],
          viewControls: embedded ? undefined : controls,
          endControls: [
            workspaceLayoutButton(model.layout, Message.ToggledSplitView(), h),
            ...(split ? [] : [deleteAction]),
          ],
          feedback: [
            ...(split ? [] : editStatus),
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
                  model.error && !model.index ? retryTasksButton(h) : undefined,
              },
              h,
            ),
          ],
        },
        h,
      ),
      detailHeader: split
        ? screenHeader(
            {
              pane: "detail",
              navigation: project
                ? [
                    selectedId
                      ? screenHeaderBack(
                          {
                            href: taskProjectPath(project.id),
                            label: `Back to ${project.name}`,
                          },
                          h,
                        )
                      : projectLabel,
                  ]
                : [workspaceLabel],
              endControls: [deleteAction],
              feedback: editStatus,
            },
            h,
          )
        : h.empty,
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
      hasSelection,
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
      dialog: h.div(
        [],
        [
          renameTaskViewDialog(savedViews, h),
          projectDialog(model.projects, toProjectMessage, h),
        ],
      ),
    },
    h,
  );
});
