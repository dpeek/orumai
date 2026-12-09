import { taskAttachmentsApi } from "./task-attachment-contract.ts";
import {
  alert,
  button,
  circleXIconPaths,
  cloudIconPaths,
  Dialog,
  DropdownMenu,
  empty,
  linkIconPaths,
  MultiCombobox,
  navigationLinks,
  sidebarGroup,
  userCheckIconPaths,
  outlineIcon,
  Sheet,
  skeleton,
  spinnerIcon,
  taskIconPaths,
  timestamp,
  trashIconPaths,
  Tooltip,
  visuallyHiddenStatus,
} from "@orumai/ui";
import { Effect, Option } from "effect";
import { Mount, Submodel } from "foldkit";
import type { ChildAttribute, Html, HtmlBuilder } from "foldkit/html";
import * as Attachments from "./task-attachments.ts";
import { markdownEditor } from "./markdown-editor-contract.ts";
import { taskDescriptionView } from "./task-description-view.ts";
import { mailMessageLink, mailRouteFor } from "./inbox-contract.ts";
import { tagNameKey, type Tag } from "./items-contract.ts";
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
  FilterCategory,
  activityTooltip,
  creationFieldsLocked,
  creationSubmitId,
  creationTitleId,
  currentListPath,
  deleteConflictMessage,
  deleteDialogId,
  filterOptionsId,
  editedTask,
  isListVisible,
  Message,
  selectedTask,
  selectedProject,
  toProjectMessage,
  selectedView,
  taskRunActivity,
  taskSortMenu,
  toFilterPopoverMessage,
  toFilterTagsMessage,
  toAttachmentsMessage,
  toDraftScreenshotMessage,
  toDeleteDialogMessage,
  toFolderSheetMessage,
  toSortMenuMessage,
  writingCreation,
  visibleTasks,
  type Model,
} from "./tasks.ts";
import { filterChoice, filterMenu } from "./filter-menu.ts";
import {
  type ScreenSwitcherInputs,
  screenHeader,
  screenHeaderBack,
  isWorkspaceSplit,
  WatchWorkspaceWidth,
  workspace,
  workspaceLayoutButton,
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
  row?: { model: Model; taskId: string },
) => {
  const outcome = isTaskRunInterrupted(run, now) ? "interrupted" : run.outcome;
  const { phase } = run;
  const label = outcome
    ? runOutcomeLabels[outcome]
    : phase === "finished"
      ? null
      : runPhaseLabels[phase];
  if (!label) return h.empty;

  const activity = outcome
    ? h.DataAttribute("outcome", outcome)
    : h.DataAttribute("activity", phase);
  const icon = outcome
    ? outlineIcon(
        h,
        outcome === "published"
          ? linkIconPaths
          : outcome === "deployed" || outcome === "project-deployed"
            ? cloudIconPaths
            : circleXIconPaths,
      )
    : spinnerIcon(h, 16);
  if (row)
    return Tooltip.tooltip(
      {
        model: activityTooltip(row.model, row.taskId),
        placement: "bottom-start",
        content: [label, runReason(run, now), run.summary]
          .filter(Boolean)
          .join(" · "),
        toParentMessage: (message) =>
          Message.GotActivityTooltipMessage({ id: row.taskId, message }),
        renderTrigger: (attributes) =>
          h.button(
            [
              ...attributes,
              h.Class("task-row-value task-activity-indicator"),
              activity,
              h.AriaLabel(label),
              h.OnUnmount(Message.UnmountedActivityTooltip({ id: row.taskId })),
            ],
            [icon],
          ),
      },
      h,
    );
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
  const resultUrl = run.reviewUrl ?? run.deploymentUrl;
  return h.section(
    [h.Class("task-latest-run"), h.AriaLabel("Latest run")],
    [
      h.h2([], ["Latest run"]),
      h.div([h.Role("status")], [runActivity(run, now, h)]),
      ...(run.summary ? [h.p([], [run.summary])] : []),
      ...(reason ? [h.p([], [reason])] : []),
      ...(resultUrl
        ? [
            h.a(
              [h.Href(resultUrl), h.Target("_blank"), h.Rel("noreferrer")],
              [run.reviewUrl ? "View review branch" : "View deployment"],
            ),
          ]
        : []),
    ],
  );
};
const filterLabels = {
  status: "Status",
  priority: "Priority",
  assignee: "Assignee",
  tags: "Tags",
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

const taskRow = (
  saved: Task,
  model: Model,
  tags: readonly Tag[],
  viewInputs: ViewInputs,
  now: number,
  h: HtmlBuilder<Message>,
) => {
  const task = editedTask(model, saved);
  const run = taskRunActivity(model, task);
  return h.tr(
    [h.Key(task.id), h.Class("task-row")],
    [
      h.td(
        [h.Class("task-activity-cell")],
        run
          ? [
              runActivity(run, model.runActivityTime, h, {
                model,
                taskId: task.id,
              }),
            ]
          : [],
      ),
      h.td(
        [],
        [
          h.a(
            [
              h.Class("task-row-link"),
              h.Href(
                model.projectId
                  ? taskProjectPath(model.projectId, task.id)
                  : model.viewId
                    ? taskViewPath(model.viewId, task.id)
                    : taskPath(task.id),
              ),
              h.DataAttribute("task-id", task.id),
              ...(model.selectedId === task.id ? [h.AriaCurrent("page")] : []),
              h.Title(task.title),
            ],
            [h.span([h.Class("task-row-title")], [task.title])],
          ),
        ],
      ),
      ...rowPropertyFields.map((field) =>
        h.td(
          [h.Key(field), h.Class(`task-property-cell task-cell-${field}`)],
          [taskProperty(model, task, field, "row", tags, viewInputs, h)],
        ),
      ),
      h.td([h.Class("task-updated-cell")], [timestamp(task.updatedAt, now, h)]),
    ],
  );
};

const taskFilterOptions = (
  filterCategory: typeof FilterCategory.Type,
  { filters, filterTags, projectId }: Model,
  tags: readonly Tag[],
  h: HtmlBuilder<Message>,
) => {
  const tagQuery = tagNameKey(filterTags.inputValue);
  const options = {
    status: () =>
      statusOptions
        .filter(
          ({ value }) =>
            !projectId || activeTaskStatuses.some((status) => status === value),
        )
        .map(({ value, label }) =>
          filterChoice(
            {
              label,
              checked: filters.statuses.includes(value),
              message: Message.ToggledStatusFilter({ value }),
            },
            h,
          ),
        ),
    priority: () =>
      priorityOptions.map(({ value, label }) => {
        const priority = value || null;
        return filterChoice(
          {
            label,
            checked: filters.priorities.includes(priority),
            message: Message.ToggledPriorityFilter({ value: priority }),
          },
          h,
        );
      }),
    assignee: () =>
      assigneeOptions.map(({ value, label }) => {
        const assignee = value || null;
        return filterChoice(
          {
            label,
            checked: filters.assignees.includes(assignee),
            message: Message.ToggledAssigneeFilter({ value: assignee }),
          },
          h,
        );
      }),
    tags: () => [
      MultiCombobox.view(
        {
          model: filterTags,
          label: "Search tags",
          placeholder: "Search tags…",
          emptyMessage: tagQuery ? "No matching tags." : "No tags yet.",
          items: tags.filter(({ name }) => tagNameKey(name).includes(tagQuery)),
          selectedValues: filters.tagIds,
          toParentMessage: toFilterTagsMessage,
        },
        h,
      ),
    ],
  };
  return options[filterCategory]();
};

const taskFilters = (
  model: Model,
  tags: readonly Tag[],
  h: HtmlBuilder<Message>,
) =>
  filterMenu(
    {
      popover: model.filterPopover,
      category: model.filterCategory,
      categories: FilterCategory.literals.map((id) => ({
        id,
        label: filterLabels[id],
      })),
      count: taskFilterCount(model.filters),
      optionsId: filterOptionsId,
      options: (category) => taskFilterOptions(category, model, tags, h),
      onOpen: (category, focusOptions) =>
        Message.OpenedFilterCategory({ category, focusOptions }),
      close: Message.ClosedFilterCategory(),
      clear: Message.ClearedFilters(),
      toPopoverMessage: toFilterPopoverMessage,
    },
    h,
  );

const taskSort = (model: Model, h: HtmlBuilder<Message>) =>
  taskSortMenu.view(
    {
      model: model.sortMenu,
      label: "Sort by",
      trigger: outlineIcon(h, ["M11 5h9m-9 7h7m-7 7h5M5 5v14m-3-3 3 3 3-3"]),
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

const taskTable = (
  rows: readonly Html[],
  label: string,
  loading: boolean,
  h: HtmlBuilder<Message>,
) =>
  h.table(
    [
      h.Class("task-table"),
      ...(loading ? [h.AriaHidden(true)] : [h.AriaLabel(label)]),
    ],
    [
      h.thead(
        [],
        [
          h.tr(
            [],
            [
              h.th(
                [h.Key("Activity"), h.Scope("col"), h.AriaLabel("Activity")],
                [],
              ),
              h.th([h.Key("Task"), h.Scope("col")], ["Task"]),
              ...rowPropertyFields.map((field) =>
                h.th(
                  [
                    h.Key(field),
                    h.Scope("col"),
                    h.Class(`task-property-cell task-cell-${field}`),
                  ],
                  [propertyLabels[field]],
                ),
              ),
              h.th(
                [
                  h.Key("Updated"),
                  h.Scope("col"),
                  h.Class("task-updated-cell"),
                ],
                ["Updated"],
              ),
            ],
          ),
        ],
      ),
      h.tbody([], [...rows]),
    ],
  );

const taskPlaceholders = (h: HtmlBuilder<Message>) =>
  Array.from({ length: 4 }, (_, index) =>
    h.tr(
      [h.Key(String(index))],
      [
        h.td([], []),
        h.td([], [skeleton(index % 2 ? "md" : "lg", h)]),
        ...rowPropertyFields.map((field) =>
          h.td(
            [h.Key(field), h.Class(`task-property-cell task-cell-${field}`)],
            [skeleton("sm", h)],
          ),
        ),
        h.td([h.Class("task-updated-cell")], [skeleton("md", h)]),
      ],
    ),
  );

const taskList = (
  model: Model,
  tags: ReadonlyArray<Tag>,
  viewInputs: ViewInputs,
  h: HtmlBuilder<Message>,
) => {
  const allTasks = model.index?.tasks ?? [];
  const view = selectedView(model);
  const project = selectedProject(model);
  const waitingForView =
    (model.viewId !== null && !view) || (model.projectId !== null && !project);
  const tasks = waitingForView ? [] : visibleTasks(model);
  const label = project?.name ?? view?.name ?? taskListLabels[model.list];
  const loading =
    (waitingForView && (model.savedViews.load || model.projects.load)) ||
    (!model.index && !model.error);
  const canClear = project
    ? taskFilterCount(model.filters) > 0
    : allTasks.length > 0;
  const emptyTitle =
    waitingForView || !model.index || tasks.length
      ? null
      : canClear
        ? "No tasks match these filters"
        : project
          ? "No active tasks"
          : "No tasks yet";
  let results: Html = h.empty;
  if (tasks.length) {
    const now = Date.now();
    results = taskTable(
      tasks.map((task) => taskRow(task, model, tags, viewInputs, now, h)),
      label,
      false,
      h,
    );
  } else if (loading) results = taskTable(taskPlaceholders(h), label, true, h);
  else if (emptyTitle) {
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
    results = empty(
      {
        title: emptyTitle,
        icon: outlineIcon(h, taskIconPaths),
        ...(action ? { action } : {}),
      },
      h,
    );
  }
  return h.section(
    [
      h.Class("workspace-list task-list"),
      h.AriaLabel("Task list"),
      h.Inert(!isListVisible(model)),
      h.Tabindex(-1),
    ],
    [
      visuallyHiddenStatus(emptyTitle, h),
      h.div(
        [
          h.Class("workspace-results task-table-scroll"),
          ...(tasks.length
            ? [
                h.Role("group"),
                h.AriaLabel("Scrollable task table"),
                h.Tabindex(0),
              ]
            : []),
        ],
        [results],
      ),
    ],
  );
};

const sortedTags = (model: Model) =>
  [...(model.index?.tags ?? [])].sort((left, right) =>
    left.name.localeCompare(right.name),
  );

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

export const createView = Submodel.defineView(
  (
    model: Model,
    {
      initialFocus,
      ...viewInputs
    }: ViewInputs & { initialFocus: ReadonlyArray<ChildAttribute> },
    h: HtmlBuilder<Message>,
  ) => {
    const creation = model.creation;
    if (!creation) return h.empty;
    const { draft, saved, upload, validatingScreenshots } = creation;
    const locked = creationFieldsLocked(model);
    const submitting = model.request?.operation._tag === "Create";
    const loadError = model.index ? null : (model.error?.message ?? null);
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
            ...taskDocument(model, draft, sortedTags(model), viewInputs, h, {
              initialFocus,
              locked,
              titleEdited: creation.titleEdited,
            }),
            alert(
              {
                message: saved
                  ? upload
                    ? null
                    : "Task created. Retry the image uploads or finish without the remaining images."
                  : (creation.error ?? loadError),
                severity: "error",
                announcement: "status",
                action:
                  loadError && !model.request ? retryTasksButton(h) : undefined,
              },
              h,
            ),
            ...(!model.index && !loadError
              ? [h.p([h.Role("status")], ["Loading tasks and tags…"])]
              : []),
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
                    focusableWhenDisabled: submitting || upload !== null,
                    disabled: saved
                      ? upload !== null
                      : model.request !== null ||
                        !model.index ||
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

const FocusDetail = Mount.define("FocusTaskDetail", {
  messages: [Message.FocusUpdated],
  execute: ({ element }) =>
    Effect.sync(() => {
      if (element instanceof HTMLElement)
        element.focus({ preventScroll: true });
      return Message.FocusUpdated();
    }),
});

const deleteTaskDialog = (model: Model, h: HtmlBuilder<Message>) => {
  const { deletion, deleteDialog } = model;
  const pending = model.request?.operation._tag === "Delete";
  const savingTask = !!deletion && saving(model.edits[deletion.id]);
  const task = selectedTask(model);
  const changed = !!deletion && task?.revision !== deletion.revision;
  return Dialog.deleteConfirmation(
    {
      model: deleteDialog,
      title: "Delete task?",
      description: `“${deletion?.title ?? ""}” and its screenshots will be permanently deleted.`,
      confirmLabel: "Delete task",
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
      onConfirm: Message.ConfirmedDelete(),
      toParentMessage: toDeleteDialogMessage,
    },
    h,
  );
};

type CreationForm = {
  initialFocus: ReadonlyArray<ChildAttribute>;
  locked: boolean;
  titleEdited: boolean;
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
              h.Required(true),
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
    h.Key(task.id),
    editor.Value(draft?.value ?? task.description),
    editor.ReadOnly(creation?.locked ?? false),
    editor.ImageCollection(taskAttachmentsApi(task.id)),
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
  viewInputs: ViewInputs,
  h: HtmlBuilder<Message>,
  creation?: CreationForm,
) => [
  h.div(
    [h.Class("task-document-header")],
    [
      taskDocumentTitle(model, task, h, creation),
      h.div(
        [h.Class("task-property-strip")],
        (
          [
            "tagIds",
            "status",
            "priority",
            "assignee",
            "projectId",
            "dueOn",
          ] as const
        ).map((field) =>
          taskProperty(
            model,
            task,
            field,
            creation ? "creation" : "detail",
            tags,
            viewInputs,
            h,
          ),
        ),
      ),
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

const taskDetail = (
  id: string,
  model: Model,
  tags: readonly Tag[],
  viewInputs: ViewInputs,
  h: HtmlBuilder<Message>,
  header?: Html,
) => {
  const saved = selectedTask(model);
  const task = saved && editedTask(model, saved);
  const run = task && taskRunActivity(model, task);
  const busy = !model.index && !model.error;
  return h.section(
    [
      h.Key(id),
      h.Class("workspace-detail task-detail"),
      h.AriaLabel("Task details"),
      h.Tabindex(-1),
      h.OnMount(FocusDetail()),
    ],
    [
      header ?? h.empty,
      ...(!task
        ? [
            h.p(
              model.error || (busy && !model.index) ? [] : [h.Role("status")],
              [
                !model.index
                  ? busy
                    ? "Loading task…"
                    : "Task details are unavailable."
                  : "Task not found.",
              ],
            ),
          ]
        : [
            h.div(
              [h.Key(task.id), h.Class("task-editor")],
              [
                ...taskDocument(model, task, tags, viewInputs, h),
                taskMailSources(task.description, h),
                ...(run
                  ? [latestRunDetails(run, model.runActivityTime, h)]
                  : []),
              ],
            ),
          ]),
      deleteTaskDialog(model, h),
    ],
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
          attributes: [h.Key(deleteDialogId), h.Title("Delete task")],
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

export const detailView = Submodel.defineView<Model, Message, ViewInputs>(
  (model, viewInputs, h) =>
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
              label: "Saved views",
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
          sidebarGroup(
            {
              label: "Projects",
              action: createProjectButton(model.projects, toProjectMessage, h),
              content: projectNavigation(
                model.projects,
                model.projectId,
                surface,
                toProjectMessage,
                h,
              ),
            },
            h,
          ),
        ],
      ),
    },
    h,
  );

const taskViewSaveActions = (model: Model, h: HtmlBuilder<Message>) => {
  const view = selectedView(model);
  if (!view || !Views.changed(view, model)) return [];
  const write = model.savedViews.writes[view.id];
  const pending = write !== undefined;
  return [
    button(
      {
        variant: "ghost",
        size: "sm",
        disabled: pending,
        focusableWhenDisabled: true,
        onClick: Message.SavedViewFilters(),
        children: [write?.input._tag === "Save" ? "Saving…" : "Save"],
      },
      h,
    ),
    button(
      {
        variant: "ghost",
        size: "sm",
        disabled: pending,
        onClick: Message.CanceledViewFilters(),
        children: ["Cancel"],
      },
      h,
    ),
  ];
};

export const view = Submodel.defineView(function tasksView(
  model: Model,
  viewInputs: ViewInputs & ScreenSwitcherInputs,
  h: HtmlBuilder<Message>,
) {
  const { screenSwitcher } = viewInputs;
  const tags = sortedTags(model);
  const { selectedId, folderSheet, list, savedViews } = model;
  const split = isWorkspaceSplit(model.layout);
  const listVisible = isListVisible(model);
  const label =
    selectedProject(model)?.name ??
    selectedView(model)?.name ??
    (model.projectId
      ? "Project"
      : model.viewId
        ? "Saved view"
        : taskListLabels[list]);
  const loadStatus =
    !model.index && !model.error && !model.creation ? "Loading tasks…" : null;
  // The load error stays visible after Add task closes, without announcing again.
  const loadErrorInDialog =
    (!model.index && model.creation) || model.error?.announcedInCreation;
  const deleteAction = taskDeleteAction(model, h);
  const editStatus = taskEditStatus(model, h);
  return workspace(
    {
      className: "tasks-workspace",
      attributes: [h.Key("tasks-workspace"), h.OnMount(WatchWorkspaceWidth())],
      layout: split ? "split" : "stacked",
      header: screenHeader(
        {
          screenSwitcher,
          title: listVisible ? label : undefined,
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
                    dialogId: folderSheet.id,
                    onClick: toFolderSheetMessage(
                      Sheet.Message.RequestedOpen(),
                    ),
                    children: [outlineIcon(h, ["M4 6h16M4 12h16M4 18h16"])],
                  },
                  h,
                ),
              ],
            ),
          ],
          viewControls:
            listVisible &&
            (model.viewId === null || selectedView(model)) &&
            (model.projectId === null || selectedProject(model))
              ? [
                  taskFilters(model, tags, h),
                  taskSort(model, h),
                  ...taskViewSaveActions(model, h),
                ]
              : undefined,
          endControls: [
            workspaceLayoutButton(model.layout, Message.ToggledSplitView(), h),
            ...(split ? [] : [deleteAction]),
          ],
          feedback: [
            ...(split ? [] : editStatus),
            visuallyHiddenStatus(
              model.projectId && model.projects.load
                ? "Loading project…"
                : model.viewId && savedViews.load
                  ? "Loading saved view…"
                  : loadStatus,
              h,
            ),
            alert(
              {
                message: model.error?.message ?? null,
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
              endControls: [deleteAction],
              feedback: editStatus,
            },
            h,
          )
        : h.empty,
      sidebar: {
        switcher: screenSwitcher,
        content: taskNavigation(model, "sidebar", h),
      },
      list: taskList(model, tags, viewInputs, h),
      hasSelection: selectedId !== null,
      ...(selectedId
        ? { detail: taskDetail(selectedId, model, tags, viewInputs, h) }
        : {}),
      sheet: Sheet.sheet(
        {
          model: folderSheet,
          title: "Task navigation",
          content: taskNavigation(model, "sheet", h),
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
