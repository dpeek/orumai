import { workspaceProjectTasks } from "./collection-view.ts";
import {
  sameWorkspaceItem,
  workspaceItemKey,
} from "./item-reference-contract.ts";
import { taskSelectionHash } from "./collection-location.ts";
import type { WorkspaceItemRef } from "./search-contract.ts";
import {
  sortedTags,
  taskListRows,
  taskTagGroups,
  type TaskList as WorkspaceTaskList,
  type TaskRow,
} from "./task-list-workspaces.ts";
import { taskAttachmentsApi } from "./task-attachment-contract.ts";
import {
  alert,
  alertDialog,
  button,
  buttonClassName,
  circleXIconPaths,
  cloudIconPaths,
  collection,
  collectionLink,
  type CollectionColumn,
  detailSection,
  squareChartGanttIconPaths,
  Dialog,
  DropdownMenu,
  empty,
  linkIconPaths,
  navigationDrawer,
  navigationLinks,
  sidebarGroup,
  userCheckIconPaths,
  outlineIcon,
  skeleton,
  spinnerIcon,
  taskIconPaths,
  timestamp,
  trashIconPaths,
  Tooltip,
  visuallyHiddenStatus,
} from "@orumai/ui";
import { Option } from "effect";
import { Submodel } from "foldkit";
import type { ChildAttribute, Html, HtmlBuilder } from "foldkit/html";
import type { HiddenTaskFields } from "./account-contract.ts";
import { type Draft, selected as selectedWorkspace } from "./creation-draft.ts";
import * as Attachments from "./task-attachments.ts";
import { markdownEditor } from "./markdown-editor-contract.ts";
import { taskDescriptionView } from "./task-description-view.ts";
import { mailMessageLink, mailRouteFor } from "./inbox-contract.ts";
import {
  itemDetail,
  itemPropertyStrip,
  type ItemDetailInputs,
} from "./item-detail.ts";
import type { Tag } from "./items-contract.ts";
import { previewDetails } from "./task-run-preview.ts";
import { isTaskRunInterrupted, type TaskRun } from "./task-run-contract.ts";
import {
  type Task,
  TaskList,
  activeTaskStatuses,
  defaultTaskStatus,
  taskDescriptionLimit,
  taskListPath,
  taskPath,
  taskProjectPath,
  taskViewPath,
  taskTitleLimit,
} from "./tasks-contract.ts";
import { taskFilterCount } from "./tasks-filters.ts";
import * as Views from "./task-views.ts";
import { savedViewActions } from "./view-navigation.ts";
import {
  createProjectButton,
  projectDialog,
  projectNavigation,
} from "./task-projects-view.ts";
import {
  createTaskViewButton,
  renameTaskViewDialog,
  savedTaskViewItems,
} from "./task-views-view.ts";
import {
  creationFieldsLocked,
  creationSubmitId,
  creationTitleId,
  currentListPath,
  deleteConflictMessage,
  deleteDialogId,
  deleteTaskButtonId,
  editedTask,
  Message,
  selectedTask,
  selectedProject,
  recentProjectRuns,
  toProjectMessage,
  selectedView,
  viewChanged,
  taskRunActivity,
  taskSortMenu,
  toAttachmentsMessage,
  toDraftScreenshotMessage,
  toFolderSheetMessage,
  toSortMenuMessage,
  writingCreation,
  type Model,
} from "./tasks.ts";
import { projectDetail } from "./project-detail.ts";
import * as Projects from "./task-projects.ts";
import { filterMenu } from "./filter-menu.ts";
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

import { type TextField, saving } from "./task-edits.ts";
import { propertyLabels, type Property } from "./task-properties.ts";
import {
  assigneeOptions,
  priorityOptions,
  statusOptions,
  taskProperty,
  type ViewInputs,
} from "./task-properties-view.ts";

const runPhaseLabels = {
  setup: "Setting up",
  implementation: "Agent working",
  "waiting-to-publish": "Waiting to publish",
  checks: "Running checks",
  deployment: "Waiting for deploy",
} satisfies Record<Exclude<TaskRun["phase"], "finished">, string>;
const runOutcomeLabels = {
  deployed: "Deployed",
  "project-deployed": "Deployed",
  published: "Published for review",
  "setup-failed": "Setup failed",
  "implementation-failed": "Implementation failed",
  "publish-failed": "Publish failed",
  "checks-failed": "Checks failed",
  "deployment-failed": "Deployment failed",
  interrupted: "Run interrupted",
} satisfies Record<NonNullable<TaskRun["outcome"]> | "interrupted", string>;

const runReason = (run: TaskRun, now: number) =>
  run.reason ??
  (isTaskRunInterrupted(run, now)
    ? "The runner stopped reporting activity."
    : null);

const runActivity = (
  run: TaskRun,
  now: number,
  h: HtmlBuilder<Message>,
  showTooltip = false,
) => {
  const outcome = isTaskRunInterrupted(run, now) ? "interrupted" : run.outcome;
  const { phase } = run;
  const label = outcome
    ? runOutcomeLabels[outcome]
    : phase === "finished"
      ? null
      : runPhaseLabels[phase];
  if (!label) return h.empty;

  const iconPaths =
    outcome === "published"
      ? linkIconPaths
      : outcome === "deployed" || outcome === "project-deployed"
        ? cloudIconPaths
        : circleXIconPaths;
  if (showTooltip) {
    const description = [runReason(run, now), previewDetails(run).summary]
      .filter(Boolean)
      .join(" · ");
    return Tooltip.iconTooltip(
      {
        label,
        ...(description ? { description } : {}),
        iconPaths,
        spinning: !outcome,
        side: "bottom",
        align: "start",
        trigger: {
          _tag: "Button",
          className: "task-row-value task-activity-indicator",
          dataAttributes: outcome
            ? { "data-outcome": outcome }
            : { "data-activity": phase },
        },
      },
      h,
    );
  }
  const activity = outcome
    ? h.DataAttribute("outcome", outcome)
    : h.DataAttribute("activity", phase);
  const icon = outcome ? outlineIcon(h, iconPaths) : spinnerIcon(h, 16);
  return h.span(
    [h.Class("task-row-value"), activity],
    [icon, h.span([], [label])],
  );
};

const latestRunDetails = (
  run: TaskRun,
  now: number,
  h: HtmlBuilder<Message>,
) => {
  const reason = runReason(run, now);
  const { summary, previewUrl } = previewDetails(run);
  const resultUrl = run.reviewUrl ?? run.deploymentUrl;
  return detailSection(
    {
      title: "Latest run",
      content: [
        h.div(
          [h.Class("task-latest-run")],
          [
            h.div([h.Role("status")], [runActivity(run, now, h)]),
            ...(summary ? [h.p([], [summary])] : []),
            ...(reason ? [h.p([], [reason])] : []),
            ...(previewUrl
              ? [
                  h.a(
                    [
                      h.Href(previewUrl),
                      h.Target("_blank"),
                      h.Rel("noreferrer"),
                    ],
                    ["Preview"],
                  ),
                ]
              : []),
            ...(resultUrl
              ? [
                  h.a(
                    [
                      h.Href(resultUrl),
                      h.Target("_blank"),
                      h.Rel("noreferrer"),
                    ],
                    [run.reviewUrl ? "View review branch" : "View deployment"],
                  ),
                ]
              : []),
          ],
        ),
      ],
    },
    h,
  );
};
const taskListLabels = {
  mine: "My tasks",
  all: "All tasks",
} satisfies Record<TaskList, string>;
const rowPropertyFields = [
  "status",
  "priority",
  "assignee",
  "tagIds",
] as const satisfies readonly Property[];

export type NativeListInputs = {
  scope: WorkspaceTaskList;
  privateMembers?: ReadonlySet<string>;
  selection: WorkspaceItemRef | null;
  scopedDetail?: () => Html;
  scopedAction?: () => Html;
  scopedLabel?: string;
  scopedFeedback: () => readonly Html[];
  rowProperty: (
    row: TaskRow,
    field: (typeof rowPropertyFields)[number],
  ) => Html;
};

const taskColumns = (
  model: Model,
  viewInputs: ViewInputs & NativeListInputs,
  h: HtmlBuilder<Message>,
): readonly CollectionColumn<TaskRow>[] => {
  const now = Date.now();
  const {
    selection,
    scope: { workspaces },
  } = viewInputs;
  return [
    {
      key: "activity",
      label: "Activity",
      hideLabel: true,
      className: "task-activity-cell",
      cell: ({ task, workspace }) => {
        const run = taskRunActivity(workspace.tasks, task);
        return run ? runActivity(run, model.runActivityTime, h, true) : h.empty;
      },
      placeholder: () => h.empty,
    },
    {
      key: "title",
      label: "Task",
      className: "task-title-cell",
      cell: ({ task: { id, title }, workspace }) => {
        const ref = { workspaceId: workspace.id, id };
        const selected = workspace.initial
          ? !selection && model.selectedId === id
          : selection !== null && sameWorkspaceItem(selection, ref);
        const link = collectionLink(
          {
            href: !workspace.initial
              ? currentListPath(model) + taskSelectionHash(ref)
              : model.projectId
                ? taskProjectPath(model.projectId, id)
                : model.viewId
                  ? taskViewPath(model.viewId, id)
                  : taskPath(id),
            title,
            className: "task-row-link",
            attributes: [
              h.DataAttribute(
                "task-id",
                workspace.initial ? id : workspaceItemKey(ref),
              ),
              ...(selected ? [h.AriaCurrent("page")] : []),
            ],
          },
          h,
        );
        if (workspaces.length < 2) return link;
        const name = workspaceSourceLabel(workspace, workspaces);
        return h.div(
          [h.Class("task-row-title")],
          [
            link,
            h.span([h.Class("task-row-workspace"), h.Title(name)], [name]),
          ],
        );
      },
      placeholder: (index) => skeleton(index % 2 ? "md" : "lg", h),
    },
    ...rowPropertyFields.map((field): CollectionColumn<TaskRow> => ({
      key: field,
      label: propertyLabels[field],
      className: `task-property-cell task-cell-${field}`,
      cell: (row) =>
        row.workspace.initial
          ? taskProperty(
              model,
              row.task,
              field,
              "row",
              row.workspace.tags,
              viewInputs,
              h,
            )
          : viewInputs.rowProperty(row, field),
      placeholder: () => skeleton("sm", h),
    })),
    {
      key: "updated",
      label: "Updated",
      className: "task-updated-cell",
      cell: ({ task }) => timestamp(task.updatedAt, now, h),
    },
  ];
};

const taskFilters = (
  { filters, filterMenu: menu, projectId }: Model,
  { scope, privateMembers }: NativeListInputs,
  h: HtmlBuilder<Message>,
) => {
  const groups = taskTagGroups(scope.workspaces);
  return filterMenu(
    {
      model: menu,
      count: taskFilterCount(filters) + (privateMembers ? 1 : 0),
      clear: Message.ClearedFilters(),
      onOpenChange: (open) => Message.ChangedFilterMenu({ open }),
      categories: [
        {
          id: "status",
          label: "Status",
          items: statusOptions
            .filter(
              ({ value }) =>
                !projectId ||
                activeTaskStatuses.some((status) => status === value),
            )
            .map(({ value, label }) => ({
              id: value,
              label,
              checked: filters.statuses.includes(value),
              message: Message.ToggledStatusFilter({ value }),
            })),
        },
        {
          id: "priority",
          label: "Priority",
          items: priorityOptions.map(({ value, label }) => ({
            id: value || "none",
            label,
            checked: filters.priorities.includes(value || null),
            message: Message.ToggledPriorityFilter({ value: value || null }),
          })),
        },
        {
          id: "assignee",
          label: "Assignee",
          items: assigneeOptions.map(({ value, label }) => ({
            id: value || "none",
            label,
            checked: filters.assignees.includes(value || null),
            message: Message.ToggledAssigneeFilter({ value: value || null }),
          })),
        },
        {
          id: "dependencies",
          label: "Dependencies",
          radio: true,
          items: (
            [
              [null, "Any"],
              ["ready", "Ready to start"],
              ["blocked", "Blocked"],
              ["blocking", "Blocking active work"],
            ] as const
          ).map(([value, label]) => ({
            id: value ?? "any",
            label,
            checked: (filters.dependencyState ?? null) === value,
            message: Message.SelectedDependencyState({ value }),
          })),
        },
        {
          id: "tags",
          label: "Tags",
          searchLabel: "Search tags",
          emptyMessage: groups.length ? "No matching tags." : "No tags yet.",
          groups: groups.flatMap(({ id, label }) =>
            label ? [{ id, label }] : [],
          ),
          items: groups.flatMap(({ tags, initial, id: workspaceId, label }) =>
            tags.map(({ id, name }) => ({
              id: initial ? id : `${workspaceId}/${id}`,
              ...(label ? { group: workspaceId } : {}),
              label: name,
              checked: initial
                ? filters.tagIds.includes(id)
                : (filters.workspaceTags?.some(
                    (tag) => tag.workspaceId === workspaceId && tag.id === id,
                  ) ?? false),
              message: Message.ToggledTagFilter({
                value: id,
                ...(initial ? {} : { workspaceId }),
              }),
            })),
          ),
        },
      ],
    },
    h,
  );
};

const taskSort = (model: Model, h: HtmlBuilder<Message>) =>
  taskSortMenu.view(
    {
      model: model.sortMenu,
      label: "Sort by",
      trigger: { iconPaths: ["M11 5h9m-9 7h7m-7 7h5M5 5v14m-3-3 3 3 3-3"] },
      selected: model.sort,
      options: [
        { value: "updated", label: "Updated" },
        { value: "priority", label: "Priority" },
        { value: "due", label: "Due date" },
      ],
      toParentMessage: toSortMenuMessage,
    },
    h,
  );

const loadingViews = ({ savedViews }: Model) =>
  !!savedViews.load || (!savedViews.catalog && !savedViews.loadError);

const projectActivity = (
  model: Model,
  h: HtmlBuilder<Message>,
  href?: (id: string) => string,
) => {
  const projectId = model.projectId;
  if (!projectId) return h.empty;
  const rows = recentProjectRuns(model);
  if (!rows.length) return h.empty;
  const now = Date.now();
  return detailSection(
    {
      title: "Recent task runs",
      content: [
        collection(
          {
            layout: "list",
            rows,
            key: ({ run }) => `run-${run.id}`,
            row: ({ task, run }) => ({
              title: task.title,
              href: href?.(task.id) ?? taskProjectPath(projectId, task.id),
              description: runActivity(run, model.runActivityTime, h),
            }),
            action: ({ run }) => timestamp(run.updatedAt, now, h),
          },
          h,
        ),
      ],
    },
    h,
  );
};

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
      activity: projectActivity({ ...model, projectId: id }, h, href),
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
  let emptyState: Html = h.empty;
  if (emptyTitle) {
    const action = canClear
      ? button(
          {
            variant: "outline",
            size: "sm",
            onClick: Message.ClearedFilters(),
            children: ["Clear filters"],
          },
          h,
        )
      : undefined;
    emptyState = embedded
      ? h.div(
          [h.Class("project-task-empty")],
          [emptyTitle, ...(action ? [action] : [])],
        )
      : empty(
          {
            title: emptyTitle,
            icon: outlineIcon(h, taskIconPaths),
            ...(action ? { action } : {}),
          },
          h,
        );
  }
  const results = collection<TaskRow, Message>(
    {
      layout: "table",
      label,
      className: "task-table",
      rowClassName: "task-row",
      rows: tasks,
      key: ({ task, workspace }) =>
        workspaceItemKey({ workspaceId: workspace.id, id: task.id }),
      columns: taskColumns(model, viewInputs, h),
      loading: Boolean(loading),
      empty: emptyState,
    },
    h,
  );
  const table = h.div(
    [
      h.Class(
        embedded ? "task-table-scroll" : "workspace-results task-table-scroll",
      ),
      ...(tasks.length && !embedded
        ? [h.Role("group"), h.AriaLabel("Scrollable task table"), h.Tabindex(0)]
        : []),
    ],
    [results],
  );
  const unavailable =
    model.projectId && !project && !Projects.loading(model.projects);
  return h.section(
    [
      h.Class("workspace-list task-list"),
      h.AriaLabel(embedded ? "Project" : "Task list"),
      h.Inert(
        !isWorkspaceSplit(model.layout) &&
          !!(model.selectedId || viewInputs.selection),
      ),
      h.Tabindex(-1),
    ],
    [
      ...(missing.length
        ? [
            alert(
              {
                message: `Task sync unavailable for ${missing.join(", ")}.`,
                severity: "error",
                announcement: "status",
              },
              h,
            ),
          ]
        : []),
      visuallyHiddenStatus(emptyTitle, h),
      usesRelationships &&
      hasInitial &&
      !model.filters.relatedWorkspaceId &&
      viewInputs.itemSyncFailed &&
      !waitingForRelationships
        ? alert(
            {
              message:
                "Showing saved relationships. Changes will appear when sync resumes.",
              severity: "error",
              announcement: "status",
            },
            h,
          )
        : h.empty,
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
                activity: projectActivity(model, h),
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

type TaskDocumentInputs = ViewInputs & { hiddenTaskFields: HiddenTaskFields };

export const createView = Submodel.defineView(
  (
    model: Model,
    {
      initialFocus,
      blocked,
      scopedDraft,
      destination,
      ...viewInputs
    }: TaskDocumentInputs & {
      initialFocus: ReadonlyArray<ChildAttribute>;
      blocked: boolean;
      scopedDraft: Draft | null;
      destination: () => Html;
    },
    h: HtmlBuilder<Message>,
  ) => {
    const creation = model.creation;
    if (!creation) return h.empty;
    const { draft, saved, upload, validatingScreenshots } = creation;
    const locked = creationFieldsLocked(model);
    const submitting = model.request?.operation._tag === "Create";
    return h.form(
      [
        h.Class("task-create-form"),
        h.OnSubmit(
          saved ? Message.RetriedDraftScreenshots() : Message.Created(),
        ),
      ],
      [
        h.div(
          [h.Class("task-editor task-create-body")],
          [
            ...taskDocument(
              model,
              draft,
              scopedDraft
                ? (selectedWorkspace(scopedDraft)?.tags ?? [])
                : sortedTags(model),
              viewInputs,
              h,
              {
                initialFocus,
                locked,
                titleEdited: creation.titleEdited,
                scopedDraft,
                destination,
              },
            ),
            alert(
              {
                message: saved
                  ? upload
                    ? null
                    : (creation.screenshots.find(({ error }) => error)?.error ??
                      "Task created. Retry the image uploads or finish without the remaining images.")
                  : creation.error !== scopedDraft?.error
                    ? creation.error
                    : null,
                severity: "error",
                announcement: "status",
              },
              h,
            ),
          ],
        ),
        h.div(
          [h.Class("task-create-footer")],
          [
            Dialog.footer(
              [
                button(
                  {
                    variant: "outline",
                    size: "sm",
                    disabled: writingCreation(model),
                    onClick: saved
                      ? Message.FinishedDraftScreenshots()
                      : Message.ClosedCreate(),
                    children: [
                      saved ? "Finish without remaining files" : "Cancel",
                    ],
                  },
                  h,
                ),
                button(
                  {
                    type: "submit",
                    size: "sm",
                    attributes: [h.Id(creationSubmitId)],
                    loading: submitting || upload !== null,
                    disabled: saved
                      ? upload !== null || blocked
                      : model.request !== null ||
                        blocked ||
                        !draft.title.trim() ||
                        draft.description.length > taskDescriptionLimit ||
                        validatingScreenshots > 0,
                    children: [
                      saved
                        ? upload
                          ? "Uploading…"
                          : "Retry image uploads"
                        : submitting
                          ? "Adding…"
                          : "Add task",
                    ],
                  },
                  h,
                ),
              ],
              h,
            ),
          ],
        ),
      ],
    );
  },
);

const deleteTaskDialog = (model: Model, h: HtmlBuilder<Message>) => {
  const { deletion } = model;
  const pending =
    model.request?.operation._tag === "Delete" || deletion?.completed === true;
  const savingTask = !!deletion && saving(model.edits[deletion.id]);
  const task = selectedTask(model);
  const changed = !!deletion && task?.revision !== deletion.revision;
  return alertDialog(
    {
      id: deleteDialogId,
      triggerId: deleteTaskButtonId,
      open: model.deleteDialogOpen,
      title: "Delete task?",
      description: `“${deletion?.title ?? ""}” and its screenshots will be permanently deleted.`,
      confirmLabel: "Delete task",
      pendingLabel: "Deleting…",
      pending,
      disabled: changed || savingTask,
      error: deletion?.completed
        ? null
        : (deletion?.error ??
          (changed
            ? task
              ? deleteConflictMessage
              : "This task has been deleted."
            : null)),
      onConfirm: Message.ConfirmedDelete,
      onDismiss: Message.DismissedDeleteDialog,
      onClosed: Message.ClosedDeleteDialog,
    },
    h,
  );
};

type CreationForm = {
  initialFocus: ReadonlyArray<ChildAttribute>;
  locked: boolean;
  titleEdited: boolean;
  scopedDraft: Draft | null;
  destination: () => Html;
};

const taskDocumentTitle = (
  model: Model,
  task: Pick<Task, "id" | "title">,
  h: HtmlBuilder<Message>,
  creation?: CreationForm,
) => {
  const draft = creation ? undefined : model.edits[task.id]?.text.title;
  const value = draft?.value ?? task.title;
  const invalid =
    (creation?.titleEdited ?? draft !== undefined) && !value.trim();
  const errorId = creation ? "task-create-title-error" : "task-title-error";
  const commitTitle = Message.BlurredText({ id: task.id, field: "title" });
  const editor = h.span(
    [h.Class("task-document-input"), h.DataAttribute("value", value)],
    [
      h.textarea([
        h.Rows(1),
        h.AriaLabel("Task title"),
        h.Value(value),
        h.Maxlength(taskTitleLimit),
        h.Placeholder(creation ? "New task" : "Task title"),
        ...(creation
          ? [
              h.Readonly(creation.locked),
              h.Id(creationTitleId),
              h.AriaRequired(true),
              ...creation.initialFocus,
            ]
          : [h.OnBlur(commitTitle)]),
        ...(invalid ? [h.AriaInvalid(true), h.AriaDescribedBy(errorId)] : []),
        h.OnInput((value) =>
          Message.EditedText({
            id: task.id,
            field: "title",
            value: value.replace(/[\r\n]+/gu, " "),
          }),
        ),
        h.OnKeyDownPreventDefault((key) =>
          key === "Enter" ? Option.some(commitTitle) : Option.none(),
        ),
      ]),
    ],
  );
  const titleStyle = [h.Class("task-document-title-text")];
  return h.div(
    [h.Class("task-document-title")],
    [
      creation ? h.div(titleStyle, [editor]) : h.h1(titleStyle, [editor]),
      ...(invalid
        ? [
            h.p(
              [h.Id(errorId), h.Role("status"), h.Class("task-title-error")],
              ["Enter a task title."],
            ),
          ]
        : []),
    ],
  );
};

const taskDocumentDescription = (
  model: Model,
  task: Pick<Task, "id" | "description" | "status"> &
    Partial<Pick<Task, "revision">>,
  h: HtmlBuilder<Message>,
  creation?: CreationForm,
) => {
  if (!creation && task.status !== defaultTaskStatus) {
    const confirmed = selectedTask(model);
    return taskDescriptionView(
      task,
      confirmed && model.accountId && model.index
        ? {
            accountId: model.accountId,
            ...(model.source ? { source: model.source } : {}),
            description: confirmed.description,
            version: model.writeVersions.tasks[task.id] ?? model.index.version,
          }
        : null,
      h,
    );
  }
  const draft = creation ? undefined : model.edits[task.id]?.text.description;
  const editor = markdownEditor.withMessage(h);
  return editor([
    h.Key(
      model.source
        ? `${model.source.workspaceId}:${model.source.accessRevision}:${task.id}`
        : task.id,
    ),
    editor.Value(draft?.value ?? task.description),
    editor.ReadOnly(creation?.locked ?? false),
    editor.ImageCollection(taskAttachmentsApi(task.id)),
    editor.ImageSource(model.source ?? null),
    editor.Label("Description"),
    editor.Placeholder("Add a description…"),
    editor.Limit(taskDescriptionLimit),
    editor.Revision(task.revision ?? null),
    editor.InlineImageUploads(
      (creation && model.creation?.inlineImageUploads) ||
        model.attachments.inlineImageUploads,
    ),
    editor.OnDescriptionImagePasted((image) => {
      const picked = Attachments.Message.Picked({ taskId: task.id, ...image });
      return creation
        ? toDraftScreenshotMessage(picked)
        : toAttachmentsMessage(picked);
    }),
    editor.OnDescriptionEdited((value) =>
      Message.EditedText({ id: task.id, field: "description", value }),
    ),
    ...(creation
      ? []
      : [
          editor.OnDescriptionBlurred(() =>
            Message.BlurredText({ id: task.id, field: "description" }),
          ),
        ]),
  ]);
};

const taskDocument = (
  model: Model,
  task: Pick<Task, "id" | TextField | Property> &
    Partial<Pick<Task, "revision">>,
  tags: readonly Tag[],
  viewInputs: TaskDocumentInputs &
    Partial<Pick<TaskDetailInputs, "dependencies">>,
  h: HtmlBuilder<Message>,
  creation?: CreationForm,
) => [
  h.div(
    [h.Class("task-document-header")],
    [
      taskDocumentTitle(model, task, h, creation),
      itemPropertyStrip(
        [
          ...(
            [
              "tagIds",
              "status",
              "priority",
              "assignee",
              "projectId",
              "dueOn",
            ] as const
          )
            .filter(
              (field) =>
                (field !== "priority" && field !== "dueOn") ||
                !viewInputs.hiddenTaskFields[field],
            )
            .map((field) =>
              taskProperty(
                model,
                task,
                field,
                creation ? "creation" : "detail",
                tags,
                viewInputs,
                h,
                creation?.scopedDraft,
              ),
            ),
          ...(!creation && viewInputs.dependencies
            ? [viewInputs.dependencies(task.id)]
            : []),
        ],
        h,
      ),
      ...(creation ? [creation.destination()] : []),
    ],
  ),
  taskDocumentDescription(model, task, h, creation),
];

const taskMailSources = (description: string, h: HtmlBuilder<Message>) => {
  const origin = window.location.origin;
  const sources = new Map<string, string>();
  for (const [, label = "", href = ""] of description.matchAll(
    /(?<![!\\])\[([^\[\]\r\n]{1,200})\]\(([^()\s]{1,512})\)/gu,
  )) {
    const url = URL.parse(href, origin);
    if (url?.origin !== origin) continue;
    const route = mailRouteFor(url.pathname, url.hash.slice(1));
    if (route?.focusMessage && route.id && label.trim())
      sources.set(mailMessageLink(route.id), label);
  }
  return sources.size
    ? h.ul(
        [h.Class("task-mail-sources"), h.AriaLabel("Mail sources")],
        [...sources].map(([href, label]) =>
          h.li([h.Key(href)], [h.a([h.Href(href)], [label])]),
        ),
      )
    : h.empty;
};

const editFeedback = (model: Model, h: HtmlBuilder<Message>) =>
  Object.entries(model.edits).flatMap(([id, draft]) => {
    if (!draft.error) return [];
    const task = model.index?.tasks.find((task) => task.id === id);
    const conflict = draft.error === "conflict";
    const name =
      !model.selectedId || model.selectedId !== id
        ? ` for “${task?.title ?? "a task"}”`
        : "";
    const action = h.div(
      [h.Class("task-edit-recovery")],
      [
        ...(task
          ? [
              button(
                {
                  variant: "outline",
                  size: "sm",
                  onClick: Message.RetriedEdit({ id }),
                  children: [conflict ? "Apply my edits" : "Retry save"],
                },
                h,
              ),
            ]
          : []),
        ...(conflict || !task
          ? [
              button(
                {
                  variant: "ghost",
                  size: "sm",
                  onClick: Message.DiscardedEdit({ id }),
                  children: [task ? "Use saved values" : "Discard draft"],
                },
                h,
              ),
            ]
          : []),
      ],
    );
    return [
      h.div(
        [h.Key(id)],
        [
          alert(
            {
              message: !task
                ? "The task is no longer available. Your draft is still in this session."
                : conflict
                  ? `The saved task changed${name}. Apply your edits to the latest version or use the saved values.`
                  : `Could not save changes${name}.`,
              severity: "error",
              announcement: "status",
              action,
            },
            h,
          ),
        ],
      ),
    ];
  });

type TaskDetailInputs = ItemDetailInputs & {
  dependencies: (id: string) => Html;
};

const taskDetail = (
  id: string,
  model: Model,
  tags: readonly Tag[],
  viewInputs: TaskDocumentInputs & TaskDetailInputs,
  h: HtmlBuilder<Message>,
  header?: Html,
) => {
  const saved = selectedTask(model);
  const task = saved && editedTask(model, saved);
  const run = task && taskRunActivity(model, task);
  const busy = !model.index && !model.error;
  return itemDetail(
    {
      id,
      kind: "task",
      header,
      body: task
        ? {
            sections: [
              ...taskDocument(model, task, tags, viewInputs, h),
              ...(model.source?.initial === false && task.author
                ? [
                    h.p(
                      [],
                      [
                        `Created by ${task.authorName ?? (task.author === "owner" ? "the workspace owner" : "a workspace member")}`,
                      ],
                    ),
                  ]
                : []),
              taskMailSources(task.description, h),
              ...(run ? [latestRunDetails(run, model.runActivityTime, h)] : []),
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

const taskDeleteAction = (model: Model, h: HtmlBuilder<Message>) =>
  model.selectedId
    ? button(
        {
          variant: "ghost",
          size: "icon-sm",
          ariaLabel: "Delete task",
          dialogId: deleteDialogId,
          attributes: [
            h.Key(deleteDialogId),
            h.Id(deleteTaskButtonId),
            h.Title("Delete task"),
            h.AriaExpanded(model.deleteDialogOpen),
          ],
          disabled: !selectedTask(model) || model.request !== null,
          onClick: Message.RequestedDelete(),
          children: [outlineIcon(h, trashIconPaths)],
        },
        h,
      )
    : h.empty;

const taskEditStatus = (model: Model, h: HtmlBuilder<Message>) => [
  h.div(
    [h.Class("task-save-state"), h.Role("status")],
    [Object.values(model.edits).some(saving) ? "Saving…" : ""],
  ),
  ...editFeedback(model, h),
];

// The native host owns the split/stacked header. Mount the same task editor
// and controls into its slots, routing their events to the selected workspace.
export const nativeTaskBody = Submodel.defineView<
  Model,
  Message,
  TaskDocumentInputs & TaskDetailInputs
>((model, inputs, h) =>
  model.selectedId
    ? taskDetail(model.selectedId, model, sortedTags(model), inputs, h)
    : h.empty,
);
export const nativeTaskAction = Submodel.defineView<Model, Message>(
  (model, h) => taskDeleteAction(model, h),
);
export const nativeTaskFeedback = Submodel.defineView<Model, Message>(
  (model, h) =>
    h.div(
      [],
      [
        ...taskEditStatus(model, h),
        alert(
          {
            message: model.error?.message ?? null,
            severity: "error",
            announcement: "status",
          },
          h,
        ),
      ],
    ),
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
        sortedTags(model),
        viewInputs,
        h,
        screenHeader(
          {
            pane: "detail",
            navigation: viewInputs.navigation?.(),
            endControls: [taskDeleteAction(model, h)],
            feedback: [
              ...taskEditStatus(model, h),
              alert(
                {
                  message: model.error?.message ?? null,
                  severity: "error",
                  announcement: "status",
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
        ),
      )
    : h.empty,
);

const taskNavigation = (
  model: Model,
  surface: Views.Surface,
  showProjects: boolean,
  h: HtmlBuilder<Message>,
) =>
  navigationLinks(
    {
      label: "Task navigation",
      variant: "sidebar",
      destinations: TaskList.literals.map((list) => ({
        href: taskListPath(list),
        label: taskListLabels[list],
        icon: outlineIcon(
          h,
          list === "mine" ? userCheckIconPaths : taskIconPaths,
        ),
        current:
          model.viewId === null &&
          model.projectId === null &&
          list === model.list,
      })),
      additionalContent: h.div(
        [h.Class("workspace-sidebar-groups")],
        [
          sidebarGroup(
            {
              label: "Views",
              action: createTaskViewButton(model.savedViews, surface, h),
              content: savedTaskViewItems(
                model.savedViews,
                model.viewId,
                surface,
                h,
              ),
            },
            h,
          ),
          showProjects
            ? sidebarGroup(
                {
                  label: "Projects",
                  action: createProjectButton(
                    model.projects,
                    toProjectMessage,
                    h,
                  ),
                  content: projectNavigation(
                    model.projects,
                    model.projectId,
                    surface,
                    toProjectMessage,
                    h,
                  ),
                },
                h,
              )
            : h.empty,
        ],
      ),
    },
    h,
  );

const taskViewSaveActions = (model: Model, h: HtmlBuilder<Message>) => {
  const view = selectedView(model);
  if (!view || !viewChanged(model)) return [];
  const write = model.savedViews.writes[view.id];
  return savedViewActions(
    {
      disabled: write !== undefined,
      saving: write?.input._tag === "Save",
      save: Message.SavedViewFilters(),
      cancel: Message.CanceledViewFilters(),
    },
    h,
  );
};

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
  const { screenSwitcher, scope, scopedDetail, scopedLabel } = viewInputs;
  const { selectedId, folderSheet, list, savedViews } = model;
  const drawerTriggerId = `${folderSheet.id}-button`;
  const split = isWorkspaceSplit(model.layout);
  const hasSelection = selectedId !== null || !!viewInputs.selection;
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
  const deleteAction =
    viewInputs.scopedAction?.() ?? taskDeleteAction(model, h);
  const editStatus = [
    ...(showInitialStatus ? taskEditStatus(model, h) : []),
    ...viewInputs.scopedFeedback(),
  ];
  const workspaceLabel = scopedLabel
    ? h.span(
        [h.Class("detail-workspace-name"), h.Title(scopedLabel)],
        [scopedLabel],
      )
    : h.empty;
  const controls =
    listVisible &&
    (model.viewId === null || selectedView(model)) &&
    (model.projectId === null || project)
      ? [
          taskFilters(model, viewInputs, h),
          viewInputs.relationFilter(),
          taskSort(model, h),
          ...(viewInputs.privateMembers ? [] : taskViewSaveActions(model, h)),
        ]
      : undefined;
  const projectLabel = h.span(
    [h.Class("project-label")],
    [outlineIcon(h, squareChartGanttIconPaths), "Project"],
  );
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
        content: taskNavigation(model, "sidebar", hasInitial, h),
      },
      list: taskList(model, viewInputs, controls ?? [], h),
      hasSelection,
      ...(scopedDetail
        ? { detail: scopedDetail() }
        : selectedId
          ? {
              detail: taskDetail(
                selectedId,
                model,
                sortedTags(model),
                viewInputs,
                h,
              ),
            }
          : project && split
            ? {
                detail: projectDetail(
                  model,
                  project,
                  {
                    activity: projectActivity(model, h),
                    related: viewInputs.related,
                  },
                  h,
                ),
              }
            : {}),
      sheet: navigationDrawer(
        {
          model: folderSheet,
          triggerId: drawerTriggerId,
          title: "Task navigation",
          content: taskNavigation(model, "sheet", hasInitial, h),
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
