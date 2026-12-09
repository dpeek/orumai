import {
  CalendarPicker,
  Dialog,
  DropdownMenu,
  MultiCombobox,
  Popover,
  Sheet,
  Tooltip,
} from "@orumai/ui";
import { Temporal } from "@js-temporal/polyfill";
import { Effect, Option, Schema } from "effect";
import { Command, Render, Update } from "foldkit";
import { focus } from "foldkit/dom";
import { defineMessageUnion } from "foldkit/message";
import { ItemId, Tag, TagCreate, tagsApi } from "./items-contract.ts";
import { clearTagChoice, createTagPrefix, tagChoices } from "./tag-picker.ts";
import { mergeById } from "./replica-records.ts";
import * as Edits from "./task-edits.ts";
import * as Views from "./task-views.ts";
import * as Projects from "./task-projects.ts";
import { defaultTaskSort, TaskSort } from "./task-views-contract.ts";
import {
  calendarChoice,
  clearChoice,
  dueChoices,
  initPicker,
  Picker,
  pickerId,
  PickerTarget,
  taskCalendar,
} from "./task-properties.ts";
import * as Attachments from "./task-attachments.ts";
import { InlineImageUploads } from "./markdown-editor-contract.ts";

import { omitTaskImageBlocks, taskImageIds } from "./task-image-markdown.ts";
import { TaskRunLeases } from "./task-run-contract.ts";
import {
  activeTaskStatuses,
  defaultTaskList,
  defaultTaskStatus,
  Task,
  taskApi,
  TaskAssignee,
  TaskCreate,
  TaskDate,
  TaskDelete,
  TaskFields,
  TaskList,
  TaskPriority,
  TaskProjectId,
  TaskRoute,
  TaskSnapshot,
  TaskStatus,
  TaskUpdate,
  tasksApi,
  tasksAccountHeader,
  tasksVersionHeader,
  taskDescriptionLimit,
  taskTagLimit,
  taskListPath,
  taskProjectPath,
  taskViewPath,
} from "./tasks-contract.ts";
import {
  emptyFilters,
  Filters,
  matchesTaskFilters,
  taskListFilters,
  toggleFilter,
} from "./tasks-filters.ts";
import {
  isWorkspaceSplit,
  readWorkspaceLayout,
  SaveWorkspaceSplitView,
  WorkspaceLayout,
  workspaceLayoutMessages,
} from "./workspace.ts";

const Draft = Schema.Struct({
  ...TaskFields.fields,
  id: ItemId,
  title: Schema.String,
  description: Schema.String,
  assignee: TaskAssignee,
  projectId: TaskProjectId,
});
const Creation = Schema.Struct({
  draft: Draft,
  initialProjectId: TaskProjectId,
  titleEdited: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  screenshots: Schema.Array(Attachments.StagedScreenshot),
  inlineImageUploads: InlineImageUploads,
  validatingScreenshots: Schema.Int,
  saved: Schema.Boolean,
  upload: Schema.NullOr(ItemId),
});
type Creation = typeof Creation.Type;
const Operation = Schema.Union([
  Schema.TaggedStruct("Create", { input: TaskCreate }),
  Schema.TaggedStruct("Save", {
    id: ItemId,
    input: TaskUpdate,
  }),
  Schema.TaggedStruct("Delete", { id: ItemId, input: TaskDelete }),
  Schema.TaggedStruct("AddTag", {
    id: ItemId,
    input: TagCreate,
    skipAttachment: Schema.optionalKey(Schema.Boolean),
  }),
]);
type Operation = typeof Operation.Type;
export const FilterCategory = Schema.Literals([
  "status",
  "priority",
  "assignee",
  "tags",
]);
export const filterOptionsId = "task-filter-options";
export const creationTitleId = "task-create-title-input";
export const creationSubmitId = "task-create-submit";
export const deleteDialogId = "task-delete-dialog";
export const deleteConflictMessage =
  "The task changed. Close this dialog and review the latest task before deleting it.";
const filterPopover = Popover.init({ id: "task-filters" });
const filterTags = MultiCombobox.init("task-filter-tags");
const closedFilterOptions = { filterCategory: null, filterTags };
const splitViewKey = "orumai.tasks.splitView";
const sortMenu = DropdownMenu.SingleSelect.init({ id: "task-sort" });
const closedTaskMenus = {
  filterPopover,
  ...closedFilterOptions,
  sortMenu,
};
export const taskSortMenu =
  DropdownMenu.SingleSelect.create<typeof TaskSort.Type>();
const WriteVersions = Schema.Record(ItemId, TaskSnapshot.fields.version);
const emptyWriteVersions = { tasks: {}, tags: {} };
const loadError = "Could not load tasks. Try again.";
export const Model = Schema.Struct({
  accountId: Schema.NullOr(Schema.String),
  replicaAttempt: Schema.Int,
  writeVersions: Schema.Struct({ tasks: WriteVersions, tags: WriteVersions }),
  index: Schema.NullOr(TaskSnapshot),
  layout: WorkspaceLayout,
  folderSheet: Sheet.Model,
  list: TaskList,
  viewId: Schema.NullOr(ItemId),
  savedViews: Views.Model,
  projectId: Schema.NullOr(ItemId),
  projects: Projects.Model,
  selectedId: Schema.NullOr(ItemId),
  edits: Schema.Record(Schema.String, Edits.Draft),
  picker: Schema.NullOr(Picker),
  tagPickerError: Schema.NullOr(Schema.String),
  attachments: Attachments.Model,
  creation: Schema.NullOr(Creation),
  deleteDialog: Dialog.Model,
  deletion: Schema.NullOr(
    Schema.Struct({
      id: ItemId,
      revision: Schema.NullOr(ItemId),
      title: Schema.String,
      error: Schema.NullOr(Schema.String),
      completed: Schema.Boolean,
    }),
  ),
  filterPopover: Popover.Model,
  filterCategory: Schema.NullOr(FilterCategory),
  filterTags: MultiCombobox.Model,
  filters: Filters,
  sort: TaskSort,
  sortMenu: DropdownMenu.SingleSelect.Model,
  request: Schema.NullOr(
    Schema.Struct({ id: Schema.String, operation: Operation }),
  ),
  runActivityTime: Schema.Number,
  runLeaseExpiries: Schema.Record(Schema.String, Schema.Int),
  activityTooltips: Schema.Record(ItemId, Tooltip.Model),
  error: Schema.NullOr(
    Schema.Struct({
      message: Schema.String,
      announcedInCreation: Schema.Boolean,
    }),
  ),
});
export type Model = typeof Model.Type;
export const hasUnsavedChanges = (model: Model) => {
  const { creation, edits, attachments, savedViews } = model;
  const view = selectedView(model);
  const rename = savedViews.rename;
  const draft = creation?.draft;
  const projectForm = model.projects.form;
  const project = Projects.find(model.projects, projectForm?.id ?? null);
  return (
    (creation !== null &&
      draft !== undefined &&
      (draft.title !== "" ||
        draft.description !== "" ||
        draft.status !== defaultTaskStatus ||
        draft.priority !== null ||
        draft.dueOn !== null ||
        draft.assignee !== "owner" ||
        draft.projectId !== creation.initialProjectId ||
        draft.tagIds.length > 0 ||
        creation.validatingScreenshots > 0)) ||
    Object.values(edits).some(
      (edit) =>
        edit.flight !== null ||
        Edits.changed(edit.pending) ||
        Object.keys(edit.text).length > 0,
    ) ||
    attachments.pending.length > 0 ||
    (view !== undefined && Views.changed(view, model)) ||
    (rename !== null &&
      rename.name !== Views.find(savedViews, rename.id)?.name) ||
    (projectForm !== null &&
      (projectForm.fields.name !== (project?.name ?? "") ||
        projectForm.fields.repositoryUrl !== (project?.repositoryUrl ?? "") ||
        projectForm.fields.baseBranch !== (project?.baseBranch ?? "main")))
  );
};
export const initial: Model = {
  accountId: null,
  replicaAttempt: 0,
  writeVersions: emptyWriteVersions,
  index: null,
  layout: { wide: false, split: false },
  folderSheet: Sheet.init({ id: "task-views" }),
  list: defaultTaskList,
  viewId: null,
  savedViews: Views.initial,
  projectId: null,
  projects: Projects.initial,
  selectedId: null,
  edits: {},
  picker: null,
  tagPickerError: null,
  attachments: Attachments.initial,
  creation: null,
  deleteDialog: Dialog.init({ id: deleteDialogId }),
  deletion: null,
  ...closedTaskMenus,
  filters: taskListFilters[defaultTaskList],
  sort: defaultTaskSort,
  request: null,
  runActivityTime: 0,
  runLeaseExpiries: {},
  activityTooltips: {},
  error: null,
};

export const init = (accountId?: string): Model => ({
  ...initial,
  accountId: accountId ?? null,
  layout: readWorkspaceLayout(splitViewKey),
});

export const isListVisible = (model: Model) =>
  model.selectedId === null || isWorkspaceSplit(model.layout);

export const Message = defineMessageUnion({
  Opened: { ...TaskRoute.fields, refresh: Schema.Boolean },
  ...workspaceLayoutMessages,
  ToggledSplitView: {},
  GotFolderSheetMessage: { message: Sheet.Message },
  GotAttachmentsMessage: { message: Attachments.Message },
  CompletedAssigneeAvatarImageMount: {},
  FocusUpdated: {},
  Retried: {},
  ReplicaChanged: { index: TaskSnapshot },
  ReplicaUnavailable: {},
  RunExpired: { at: Schema.Number },
  RunLeasesRenewed: { leases: TaskRunLeases },
  GotActivityTooltipMessage: { id: ItemId, message: Tooltip.Message },
  UnmountedActivityTooltip: { id: ItemId },
  OpenedCreate: { projectId: Schema.optionalKey(ItemId) },
  ClosedCreate: {},
  Created: {},
  DismissedCreate: {},
  GotDraftScreenshot: { message: Attachments.Message },
  RetriedDraftScreenshots: {},
  FinishedDraftScreenshots: {},
  GotFilterPopoverMessage: { message: Popover.Message },
  OpenedFilterCategory: {
    category: FilterCategory,
    focusOptions: Schema.Boolean,
  },
  ClosedFilterCategory: {},
  ToggledStatusFilter: { value: TaskStatus },
  ToggledPriorityFilter: { value: TaskPriority },
  ToggledAssigneeFilter: { value: TaskAssignee },
  GotFilterTagsMessage: { message: MultiCombobox.Message },
  ClearedFilters: {},
  GotSortMenuMessage: { message: DropdownMenu.SingleSelect.Message },
  GotViewMessage: { message: Views.Message },
  GotProjectMessage: { message: Projects.Message },
  SavedViewFilters: {},
  CanceledViewFilters: {},
  EditedText: { id: ItemId, field: Edits.TextField, value: Schema.String },
  BlurredText: { id: ItemId, field: Edits.TextField },
  TextDebounced: { id: ItemId, field: Edits.TextField, timer: Schema.String },
  LeftTaskView: {},
  RetriedEdit: { id: ItemId },
  DiscardedEdit: { id: ItemId },
  GotPropertyPopover: { target: PickerTarget, message: Popover.Message },
  GotPropertySearch: { target: PickerTarget, message: MultiCombobox.Message },
  GotPropertyCalendar: {
    target: PickerTarget,
    message: CalendarPicker.Message,
  },
  FocusedPropertyCalendar: { target: PickerTarget },
  RequestedDelete: {},
  ConfirmedDelete: {},
  GotDeleteDialogMessage: { message: Dialog.Message },
  TaskCreated: {
    request: Schema.String,
    task: Task,
    version: Schema.NullOr(TaskSnapshot.fields.version),
  },
  TaskSaved: {
    request: Schema.String,
    task: Task,
    conflict: Schema.Boolean,
    version: Schema.NullOr(TaskSnapshot.fields.version),
  },
  TaskDeleted: {
    request: Schema.String,
    id: ItemId,
    version: Schema.NullOr(TaskSnapshot.fields.version),
  },
  DeleteConflict: { request: Schema.String },
  TagCreated: {
    request: Schema.String,
    tag: Tag,
    version: Schema.NullOr(TaskSnapshot.fields.version),
  },
  Failed: { request: Schema.String, error: Schema.String },
  SessionExpired: { request: Schema.String },
  ImageAccessDenied: { accountId: Schema.String },
});
export type Message = typeof Message.Type;
export const OutMessage = defineMessageUnion({
  OpenList: { mode: Schema.Literals(["push", "replace"]) },
  MissingView: {},
  ViewOutcome: { outcome: Views.OutMessage },
  ProjectSaved: {},
  SessionExpired: {},
});
export type OutMessage = typeof OutMessage.Type;

export const selectedView = (model: Model) =>
  Views.find(model.savedViews, model.viewId);

export const selectedProject = (model: Model) =>
  Projects.find(model.projects, model.projectId);

export const currentListPath = ({ list, viewId, projectId }: Model) =>
  projectId
    ? taskProjectPath(projectId)
    : viewId
      ? taskViewPath(viewId)
      : taskListPath(list);

export const toProjectMessage = (message: Projects.Message) =>
  Message.GotProjectMessage({ message });

const foldProjects = (model: Model, message: Projects.Message) => {
  if (!model.accountId) return { model };
  const result = Projects.update(model.projects, message, model.accountId);
  return {
    model: { ...model, projects: result.model },
    commands: Command.mapMessages(result.commands ?? [], toProjectMessage),
    ...(result.outMessage
      ? {
          outMessage:
            result.outMessage._tag === "Saved"
              ? OutMessage.ProjectSaved()
              : OutMessage.SessionExpired(),
        }
      : {}),
  };
};

export const toViewMessage = (message: Views.Message) =>
  Message.GotViewMessage({ message });

const foldSavedViews = Update.foldChild({
  update: Views.update,
  read: (model: Model) => Option.some(model.savedViews),
  write: (model, savedViews) => {
    const next = { ...model, savedViews };
    if (model.savedViews.views !== null || savedViews.views === null)
      return next;
    const view = selectedView(next);
    return view ? { ...next, filters: view.filters, sort: view.sort } : next;
  },
  toParentMessage: toViewMessage,
  foldOutMessage:
    (
      outcome: Views.OutMessage,
    ): Update.StepWithOutMessage<Model, Message, OutMessage> =>
    (model) => {
      if (outcome._tag === "SessionExpired")
        return { model, outMessage: OutMessage.SessionExpired() };
      const result =
        (outcome._tag === "Created" || outcome._tag === "Deleted") &&
        model.folderSheet.isOpen
          ? foldFolderSheet(model, Sheet.Message.RequestedClose())
          : { model };
      return { ...result, outMessage: OutMessage.ViewOutcome({ outcome }) };
    },
});

export const toAttachmentsMessage = (
  message: typeof Attachments.Message.Type,
) => Message.GotAttachmentsMessage({ message });

const foldAttachments = Update.foldChild({
  update: Attachments.update,
  read: (model: Model) => Option.some(model.attachments),
  write: (model, attachments) => ({ ...model, attachments }),
  toParentMessage: toAttachmentsMessage,
  foldOutMessage: () => (model) => ({
    model,
    outMessage: OutMessage.SessionExpired(),
  }),
});

export const toFolderSheetMessage = (message: typeof Sheet.Message.Type) =>
  Message.GotFolderSheetMessage({ message });
export const closeFolderSheet = () =>
  toFolderSheetMessage(Sheet.Message.RequestedClose());

const foldFolderSheet = Update.foldChild({
  update: Sheet.update,
  read: (model: Model) => Option.some(model.folderSheet),
  write: (model, folderSheet) => ({ ...model, folderSheet }),
  toParentMessage: toFolderSheetMessage,
  foldOutMessage: () => (model) => ({ model }),
});

export const toDeleteDialogMessage = (message: typeof Dialog.Message.Type) =>
  Message.GotDeleteDialogMessage({ message });

const foldDeleteDialog = Update.foldChild({
  update: Dialog.update,
  read: (model: Model) => Option.some(model.deleteDialog),
  write: (model, deleteDialog) => ({ ...model, deleteDialog }),
  toParentMessage: toDeleteDialogMessage,
  foldOutMessage: () => (model) => ({ model }),
});

export const toFilterPopoverMessage = (message: typeof Popover.Message.Type) =>
  Message.GotFilterPopoverMessage({ message });

const foldFilterPopover = Update.foldChild({
  update: Popover.update,
  read: (model: Model) => Option.some(model.filterPopover),
  write: (model, filterPopover) => ({ ...model, filterPopover }),
  toParentMessage: toFilterPopoverMessage,
  foldOutMessage: (out) => (model) => ({
    model: out._tag === "Closed" ? { ...model, ...closedFilterOptions } : model,
  }),
});

export const toSortMenuMessage = (
  message: typeof DropdownMenu.SingleSelect.Message.Type,
) => Message.GotSortMenuMessage({ message });

const foldSortMenu = Update.foldChild({
  update: taskSortMenu.update,
  read: (model: Model) => Option.some(model.sortMenu),
  write: (model, sortMenu) => ({ ...model, sortMenu }),
  toParentMessage: toSortMenuMessage,
  foldOutMessage:
    ({ value }) =>
    (model) => ({
      model: Schema.is(TaskSort)(value) ? { ...model, sort: value } : model,
    }),
});

const initActivityTooltip = (id: string) =>
  Tooltip.init({ id: `task-activity-${id}` });

export const activityTooltip = (model: Model, id: string) =>
  model.activityTooltips[id] ?? initActivityTooltip(id);

const foldActivityTooltip = Update.foldChildAt({
  update: (model, message: typeof Tooltip.Message.Type) => {
    const { model: next, commands } = Tooltip.update(model, message);
    return { model: next, commands };
  },
  readAt: (model: Model, id: string) =>
    findTask(model, id)?.latestRun
      ? Option.some(activityTooltip(model, id))
      : Option.none(),
  writeAt: (model, id, tooltip) => ({
    ...model,
    activityTooltips: { ...model.activityTooltips, [id]: tooltip },
  }),
  toParentMessage: (id, message) =>
    Message.GotActivityTooltipMessage({ id, message }),
});

export const toFilterTagsMessage = (
  message: typeof MultiCombobox.Message.Type,
) => Message.GotFilterTagsMessage({ message });

const foldFilterTags = Update.foldChild({
  update: MultiCombobox.update,
  read: (model: Model) =>
    model.filterCategory === "tags"
      ? Option.some(model.filterTags)
      : Option.none(),
  write: (model, filterTags) => ({ ...model, filterTags }),
  toParentMessage: toFilterTagsMessage,
  foldOutMessage: (out) => (model) => ({
    model:
      out._tag === "Selected"
        ? {
            ...model,
            filters: {
              ...model.filters,
              tagIds: toggleFilter(model.filters.tagIds, out.value),
            },
          }
        : model,
  }),
});

const FocusFilterOptions = Command.define("FocusTaskFilterOptions", {
  messages: [Message.FocusUpdated],
  execute: focus(`#${filterOptionsId} input`, { preventScroll: true }).pipe(
    Effect.ignore,
    Effect.as(Message.FocusUpdated()),
  ),
});

const FocusFilterTrigger = Command.define("FocusTaskFilterTrigger", {
  messages: [Message.FocusUpdated],
  execute: focus(`#${Popover.buttonId(filterPopover.id)}`, {
    preventScroll: true,
  }).pipe(Effect.ignore, Effect.as(Message.FocusUpdated())),
});

const RecoverViewFilterFocus = Command.define("RecoverTaskViewFilterFocus", {
  messages: [Message.FocusUpdated],
  execute: Render.afterCommit.pipe(
    Effect.andThen(
      Effect.sync(() => {
        if (document.activeElement === document.body)
          document.getElementById(Popover.buttonId(filterPopover.id))?.focus();
        return Message.FocusUpdated();
      }),
    ),
  ),
});

const FocusList = Command.define("FocusTaskList", {
  args: { id: ItemId },
  messages: [Message.FocusUpdated],
  execute: ({ id }) => {
    const list = ".tasks-workspace:not([data-panel]) .task-list";
    return focus(`${list} [data-task-id="${id}"]`, {
      preventScroll: true,
    }).pipe(
      Effect.catch(() => focus(list, { preventScroll: true })),
      Effect.ignore,
      Effect.as(Message.FocusUpdated()),
    );
  },
});

const RecoverTaskRowFocus = Command.define("RecoverTaskRowFocus", {
  args: { rowId: Schema.NullOr(ItemId) },
  messages: [Message.FocusUpdated],
  execute: ({ rowId }) =>
    Render.afterCommit.pipe(
      Effect.andThen(
        Effect.sync(() => {
          if (document.activeElement === document.body) {
            const list = document.querySelector<HTMLElement>(
              ".task-list:not([inert])",
            );
            const link = rowId
              ? list?.querySelector<HTMLAnchorElement>(
                  `[data-task-id="${rowId}"]`,
                )
              : null;
            (link ?? list)?.focus();
          }
          return Message.FocusUpdated();
        }),
      ),
    ),
});

const FocusCreateSubmit = Command.define("FocusTaskCreateSubmit", {
  messages: [Message.FocusUpdated],
  execute: focus(`#${creationSubmitId}`).pipe(
    Effect.ignore,
    Effect.as(Message.FocusUpdated()),
  ),
});

const FocusRetryTarget = Command.define("FocusTaskRetryTarget", {
  args: { inCreation: Schema.Boolean },
  messages: [Message.FocusUpdated],
  execute: ({ inCreation }) =>
    focus(
      inCreation
        ? `#${creationTitleId}`
        : ".tasks-workspace.workspace-stacked > .workspace-header",
      { preventScroll: true },
    ).pipe(Effect.ignore, Effect.as(Message.FocusUpdated())),
});

const FocusPropertyCalendar = Command.define("FocusTaskPropertyCalendar", {
  args: { target: PickerTarget, selector: Schema.String },
  messages: [Message.FocusedPropertyCalendar],
  execute: ({ target, selector }) =>
    Render.afterCommit.pipe(
      Effect.andThen(focus(selector, { preventScroll: true })),
      Effect.ignore,
      Effect.as(Message.FocusedPropertyCalendar({ target })),
    ),
});

const DebounceText = Command.define("DebounceTaskText", {
  args: { id: ItemId, field: Edits.TextField, timer: Schema.String },
  messages: [Message.TextDebounced],
  execute: (args) =>
    Effect.sleep(500).pipe(Effect.as(Message.TextDebounced(args))),
});

const responseVersion = (response: Response) => {
  const version = response.headers.get(tasksVersionHeader);
  const decoded = version === null ? undefined : Number(version);
  // Older Workers can still serve task writes during a rollout.
  return Schema.is(TaskSnapshot.fields.version)(decoded) ? decoded : null;
};

const Request = Command.define("RequestTasks", {
  args: {
    accountId: Schema.String,
    request: Schema.String,
    operation: Operation,
  },
  messages: [
    Message.TaskCreated,
    Message.TaskSaved,
    Message.TaskDeleted,
    Message.DeleteConflict,
    Message.TagCreated,
    Message.Failed,
    Message.SessionExpired,
  ],
  execute: ({ accountId, request, operation }) =>
    Effect.tryPromise(async (signal) => {
      const path =
        operation._tag === "AddTag"
          ? tagsApi
          : operation._tag === "Create"
            ? tasksApi
            : taskApi(operation.id);
      const method =
        operation._tag === "Delete"
          ? "DELETE"
          : operation._tag === "Save"
            ? "PUT"
            : "POST";
      const response = await fetch(path, {
        method,
        signal,
        cache: "no-store",
        headers: {
          [tasksAccountHeader]: accountId,
          "content-type": "application/json",
          "x-effect-auth-csrf": "1",
        },
        body: JSON.stringify(operation.input),
      });
      if (response.status === 401 || response.status === 403)
        return Message.SessionExpired({ request });
      const version = responseVersion(response);
      const conflict = response.status === 409;
      if (operation._tag === "Delete") {
        if (conflict) return Message.DeleteConflict({ request });
        if (response.status === 204 || response.status === 404)
          return Message.TaskDeleted({ request, id: operation.id, version });
      }
      if (!response.ok && !(operation._tag === "Save" && conflict))
        throw new Error("Task request failed.");
      if (operation._tag === "AddTag")
        return Message.TagCreated({
          request,
          tag: Schema.decodeUnknownSync(Tag)(await response.json()),
          version,
        });
      const task = Schema.decodeUnknownSync(Task)(await response.json());
      return operation._tag === "Create"
        ? Message.TaskCreated({ request, task, version })
        : Message.TaskSaved({ request, task, conflict, version });
    }).pipe(
      Effect.catch(() =>
        Effect.succeed(
          Message.Failed({
            request,
            error: {
              Create: "Could not add the task. Try again.",
              Save: "Could not save the task. Try again.",
              Delete: "Could not delete the task. Try again.",
              AddTag: "Could not add the tag. Try again.",
            }[operation._tag],
          }),
        ),
      ),
    ),
});

const isCreationWrite = (model: Model, operation: Operation | undefined) =>
  operation?._tag === "Create" ||
  (operation?._tag === "AddTag" && operation.id === model.creation?.draft.id);

const start = (
  model: Model,
  operation: Operation,
): Update.Return<Model, Message> => {
  if (model.request || !model.accountId) return { model };
  const id = crypto.randomUUID();
  return {
    model: {
      ...model,
      request: { id, operation },
      error: isCreationWrite(model, operation) ? model.error : null,
    },
    commands: [Request({ accountId: model.accountId, request: id, operation })],
  };
};

export const selectedTask = (model: Model) =>
  model.index?.tasks.find((task) => task.id === model.selectedId) ?? null;

const priorityRank = { "": 0, low: 1, medium: 2, high: 3, urgent: 4 };
export const visibleTasks = ({ index, filters, sort, projectId }: Model) =>
  (index?.tasks ?? [])
    .filter(
      (task) =>
        (!projectId ||
          (task.projectId === projectId &&
            activeTaskStatuses.some((status) => status === task.status))) &&
        matchesTaskFilters(task, filters),
    )
    .sort((left, right) => {
      if (sort === "priority") {
        const order =
          priorityRank[right.priority ?? ""] -
          priorityRank[left.priority ?? ""];
        if (order) return order;
      }
      if (sort === "due") {
        const order = (left.dueOn ?? "9999-99-99").localeCompare(
          right.dueOn ?? "9999-99-99",
        );
        if (order) return order;
      }
      return (
        right.updatedAt - left.updatedAt || right.id.localeCompare(left.id)
      );
    });

export const writingCreation = (model: Model) =>
  !!model.creation?.upload || isCreationWrite(model, model.request?.operation);

export const creationFieldsLocked = (model: Model) =>
  !!model.creation?.saved || model.request?.operation._tag === "Create";

const draftForPicker = (model: Model, target: PickerTarget) =>
  target.surface === "creation" && model.creation?.draft.id === target.id
    ? model.creation
    : null;

const taskForPicker = (model: Model, target: PickerTarget) =>
  target.surface !== "creation" && !model.creation
    ? findTask(model, target.id)
    : undefined;

const findTask = (model: Model, id: string) =>
  model.index?.tasks.find((task) => task.id === id);

export const editedTask = (model: Model, task: Task) =>
  Edits.overlay(task, model.edits[task.id]);

const setDraft = (
  model: Model,
  id: string,
  draft: Edits.Draft | undefined,
): Model => {
  const edits = { ...model.edits };
  if (
    draft &&
    (draft.flight ||
      draft.error ||
      Edits.changed(draft.pending) ||
      Object.keys(draft.text).length)
  )
    edits[id] = draft;
  else delete edits[id];
  return { ...model, edits };
};

const stageEdit = (model: Model, task: Task, patch: Edits.Patch) =>
  setDraft(
    model,
    task.id,
    Edits.stage(task, model.edits[task.id] ?? Edits.init(task), patch),
  );

const flushText = (
  model: Model,
  id: string,
  field: Edits.TextField,
  blur: boolean,
) => {
  const task = findTask(model, id);
  const draft = model.edits[id];
  return task && draft
    ? setDraft(model, id, Edits.commitText(task, draft, field, blur))
    : model;
};

const updatePopover = (
  model: Model,
  target: PickerTarget,
  message: typeof Popover.Message.Type,
): Update.Return<Model, Message> => {
  const id = pickerId(target);
  const picker =
    model.picker && pickerId(model.picker) === id ? model.picker : null;
  if (
    !picker &&
    !["RequestedOpen", "PressedPointerOnButton", "ClickedButton"].includes(
      message._tag,
    )
  )
    return { model };
  if (
    (!draftForPicker(model, target) && !taskForPicker(model, target)) ||
    (target.surface === "creation" && creationFieldsLocked(model)) ||
    (picker?.calendarFocusing && message._tag === "BlurredPanel")
  )
    return { model };
  const base = picker?.popover ?? Popover.init({ id });
  const result = Popover.update(base, message);
  if (!picker && !result.model.isOpen) return { model };
  const opening = result.model.isOpen && !base.isOpen;
  return {
    model: {
      ...model,
      tagPickerError: opening ? null : model.tagPickerError,
      picker: {
        ...(opening || !picker ? initPicker(target) : picker),
        popover: result.model,
      },
    },
    commands: Command.mapMessages(result.commands ?? [], (message) =>
      Message.GotPropertyPopover({ target, message }),
    ),
  };
};

const stageProperty = (
  model: Model,
  picker: PickerTarget,
  patch: Edits.Patch,
) => {
  const creation = draftForPicker(model, picker);
  if (creation)
    return {
      ...model,
      creation: { ...creation, draft: { ...creation.draft, ...patch } },
    };
  const task = taskForPicker(model, picker);
  return task ? stageEdit(model, task, patch) : model;
};

const chooseProperty = (
  model: Model,
  picker: Picker,
  value: string,
  fromCalendar = false,
): Update.Return<Model, Message> => {
  const task = taskForPicker(model, picker);
  const current =
    draftForPicker(model, picker)?.draft ?? (task && editedTask(model, task));
  if (
    !current ||
    (picker.surface === "creation" && creationFieldsLocked(model))
  )
    return { model };
  const { field, id } = picker;
  if (field === "tagIds") {
    const { choices } = tagChoices(
      picker.search.inputValue,
      current.tagIds,
      model.index?.tags ?? [],
    );
    if (
      value !== clearTagChoice &&
      !choices.some(({ id, disabled }) => id === value && !disabled)
    )
      return { model };
    if (value.startsWith(createTagPrefix))
      return start(
        { ...model, tagPickerError: null },
        {
          _tag: "AddTag",
          id,
          input: { name: value.slice(createTagPrefix.length) },
        },
      );
    const clearing = value === clearTagChoice;
    const tagIds = clearing ? [] : toggleFilter(current.tagIds, value);
    const request = model.request;
    const cancelAttachment =
      clearing &&
      request?.operation._tag === "AddTag" &&
      request.operation.id === id;
    return {
      model: stageProperty(
        {
          ...model,
          ...(cancelAttachment
            ? {
                request: {
                  ...request,
                  operation: { ...request.operation, skipAttachment: true },
                },
              }
            : {}),
          picker: {
            ...picker,
            search: { ...picker.search, maybeActiveItemIndex: Option.none() },
          },
        },
        picker,
        { tagIds },
      ),
    };
  }
  if (field === "dueOn" && value === calendarChoice) {
    const calendar = taskCalendar(picker, current.dueOn);
    return {
      model: {
        ...model,
        picker: { ...picker, calendar, calendarFocusing: true },
      },
      commands: [
        FocusPropertyCalendar({
          target: {
            id: picker.id,
            field: picker.field,
            surface: picker.surface,
          },
          selector: `#${calendar.id}-grid`,
        }),
      ],
    };
  }
  let patch: Edits.Patch;
  if (field === "dueOn") {
    const date =
      value === clearChoice
        ? null
        : fromCalendar
          ? value
          : dueChoices(picker.today).find(({ id }) => id === value)?.date;
    if (date !== null && !Schema.is(TaskDate)(date)) return { model };
    patch = { dueOn: date };
  } else if (field === "status") {
    if (!Schema.is(TaskStatus)(value)) return { model };
    patch = { status: value };
  } else if (field === "priority") {
    const priority = value || null;
    if (!Schema.is(TaskPriority)(priority)) return { model };
    patch = { priority };
  } else if (field === "projectId") {
    const projectId = value || null;
    if (projectId && !Projects.find(model.projects, projectId))
      return { model };
    patch = { projectId };
  } else {
    const assignee = value || null;
    if (!Schema.is(TaskAssignee)(assignee)) return { model };
    patch = { assignee };
  }
  return updatePopover(
    stageProperty(model, picker, patch),
    picker,
    Popover.Message.RequestedClose(),
  );
};

const updateSearch = (
  model: Model,
  target: PickerTarget,
  message: typeof MultiCombobox.Message.Type,
): Update.Return<Model, Message> => {
  const picker = model.picker;
  if (!picker?.popover.isOpen || pickerId(picker) !== pickerId(target))
    return { model };
  const result = MultiCombobox.update(picker.search, message);
  const current = { ...picker, search: result.model };
  const next = {
    ...model,
    picker: current,
    tagPickerError:
      message._tag === "UpdatedInputValue" ? null : model.tagPickerError,
  };
  if (result.outMessage?._tag === "Selected")
    return chooseProperty(next, current, result.outMessage.value);
  return {
    model: next,
    commands: Command.mapMessages(result.commands ?? [], (message) =>
      Message.GotPropertySearch({ target, message }),
    ),
  };
};

type Collection = "tasks" | "tags";
type Snapshot = typeof TaskSnapshot.Type;

// A write confirms one record at its D1 version. Keep it visible while the
// complete replica catches up, without advancing the collection watermark.
const applyWrite = <K extends Collection>(
  model: Model,
  key: K,
  id: string,
  record: Snapshot[K][number] | null,
  version: number | null,
): Model => {
  const { index, writeVersions } = model;
  if (!index) return model;
  // A response without a version is superseded by the next confirmed snapshot.
  const confirmedAt = version ?? index.version + 1;
  if (
    confirmedAt <= index.version ||
    confirmedAt < (writeVersions[key][id] ?? 0)
  )
    return model;
  return {
    ...model,
    replicaAttempt:
      version === null ? model.replicaAttempt + 1 : model.replicaAttempt,
    index: {
      ...index,
      [key]: mergeById<Snapshot[K][number]>(
        index[key],
        record ? [record] : [],
        [id],
      ),
    },
    writeVersions: {
      ...writeVersions,
      [key]: { ...writeVersions[key], [id]: confirmedAt },
    },
  };
};

const reconcileWrites = <A extends { readonly id: string }>(
  incoming: readonly A[],
  current: readonly A[],
  versions: Readonly<Record<string, number>>,
  version: number,
) => {
  const pending = Object.entries(versions).filter(([, at]) => at > version);
  if (!pending.length) return { records: incoming, versions: {} };
  const ids = new Set(pending.map(([id]) => id));
  return {
    records: mergeById(
      incoming,
      current.filter(({ id }) => ids.has(id)),
      [...ids],
    ),
    versions: Object.fromEntries(pending),
  };
};

const applyIndex = (model: Model, snapshot: Snapshot): Model => {
  if (model.index && snapshot.version <= model.index.version) return model;
  const tasks = reconcileWrites(
    snapshot.tasks,
    model.index?.tasks ?? [],
    model.writeVersions.tasks,
    snapshot.version,
  );
  const tags = reconcileWrites(
    snapshot.tags,
    model.index?.tags ?? [],
    model.writeVersions.tags,
    snapshot.version,
  );
  const index = {
    version: snapshot.version,
    tasks: tasks.records,
    tags: tags.records,
  };
  const availableTasks = new Set(index.tasks.map(({ id }) => id));
  const edits = { ...model.edits };
  for (const [id, draft] of Object.entries(edits)) {
    if (!draft.flight && !availableTasks.has(id))
      edits[id] = Edits.rejected(draft, "conflict");
  }
  const next = {
    ...model,
    index,
    edits,
    writeVersions: { tasks: tasks.versions, tags: tags.versions },
    runActivityTime: Math.max(model.runActivityTime, Date.now()),
    error: model.error?.message === loadError ? null : model.error,
  };
  const availableTags = new Set(index.tags.map(({ id }) => id));
  const availableTagIds = (ids: readonly string[]) =>
    ids.filter((id) => availableTags.has(id));
  return {
    ...next,
    filters: {
      ...model.filters,
      tagIds: availableTagIds(model.filters.tagIds),
    },
    creation: model.creation && {
      ...model.creation,
      draft: {
        ...model.creation.draft,
        tagIds: availableTagIds(model.creation.draft.tagIds),
      },
    },
  };
};

const runLeaseKey = (taskId: string, runId: string) => `${taskId}/${runId}`;

export const taskRunActivity = (model: Model, task: Task) => {
  const run = task.latestRun;
  if (run === null || run.expiresAt === null || run.phase === "finished")
    return run;
  const expiresAt = model.runLeaseExpiries[runLeaseKey(task.id, run.id)];
  return expiresAt !== undefined && expiresAt > run.expiresAt
    ? { ...run, expiresAt }
    : run;
};

const renewRunLeases = (
  model: Model,
  leases: typeof TaskRunLeases.Type,
): Model => {
  const now = Math.max(model.runActivityTime, Date.now());
  const expiries = Object.fromEntries(
    Object.entries(model.runLeaseExpiries).filter(([, expiry]) => expiry > now),
  );
  // Keep renewals that arrive ahead of the matching collection snapshot.
  for (const { taskId, runId, expiresAt } of leases) {
    const key = runLeaseKey(taskId, runId);
    if (expiresAt > Math.max(now, expiries[key] ?? 0))
      expiries[key] = expiresAt;
  }
  return { ...model, runActivityTime: now, runLeaseExpiries: expiries };
};

export const nextRunExpiry = (model: Model) => {
  let next: number | null = null;
  for (const task of model.index?.tasks ?? []) {
    const expiresAt = taskRunActivity(model, task)?.expiresAt;
    if (expiresAt != null && expiresAt > model.runActivityTime)
      next = Math.min(next ?? expiresAt, expiresAt);
  }
  return next;
};

export const toDraftScreenshotMessage = (
  message: typeof Attachments.Message.Type,
) => Message.GotDraftScreenshot({ message });

const finishCreation = (
  model: Model,
  creation: Creation,
): Update.ReturnWithOutMessage<Model, Message, OutMessage> => {
  const { id, description } = creation.draft;
  const task = findTask(model, id);
  const next = task
    ? stageEdit(model, task, {
        description: omitTaskImageBlocks(
          description,
          id,
          new Set(creation.screenshots.map((image) => image.id)),
        ),
      })
    : model;
  return { model: { ...next, creation: null, picker: null } };
};

const uploadDraftScreenshots = (
  model: Model,
  creation: Creation,
): Update.ReturnWithOutMessage<Model, Message, OutMessage> => {
  const screenshot = creation.screenshots.find(({ error }) => error === null);
  if (!screenshot)
    return creation.screenshots.length
      ? { model: { ...model, creation: { ...creation, upload: null } } }
      : finishCreation(model, creation);

  const { id, name, file } = screenshot;
  return {
    model: {
      ...model,
      creation: { ...creation, upload: id },
    },
    commands: Command.mapMessages(
      [
        Attachments.Run({
          taskId: creation.draft.id,
          id,
          name,
          file,
        }),
      ],
      toDraftScreenshotMessage,
    ),
  };
};

const updateDraftScreenshots = (
  model: Model,
  message: typeof Attachments.Message.Type,
): Update.ReturnWithOutMessage<Model, Message, OutMessage> => {
  const creation = model.creation;
  if (!creation) return { model };
  switch (message._tag) {
    case "Picked":
      if (message.taskId !== creation.draft.id || creationFieldsLocked(model))
        return { model };
      return {
        model: {
          ...model,
          creation: {
            ...creation,
            validatingScreenshots: creation.validatingScreenshots + 1,
          },
        },
        commands: Command.mapMessages(
          [
            Attachments.ValidateDraftScreenshot({
              draftId: creation.draft.id,
              id: message.id,
              file: message.file,
            }),
          ],
          toDraftScreenshotMessage,
        ),
      };
    case "Validated":
      if (message.draftId !== creation.draft.id) return { model };
      return {
        model: {
          ...model,
          creation: {
            ...creation,
            validatingScreenshots: creation.validatingScreenshots - 1,
            screenshots: message.screenshot
              ? [...creation.screenshots, message.screenshot]
              : creation.screenshots,
            inlineImageUploads: {
              ...creation.inlineImageUploads,
              [message.id]: message.screenshot?.file ?? message.error!,
            },
          },
        },
      };
    case "Uploaded":
    case "Failed": {
      const upload = creation.upload;
      if (upload !== message.request) return { model };
      const screenshots =
        message._tag === "Uploaded"
          ? creation.screenshots.filter(({ id }) => id !== upload)
          : creation.screenshots.map((entry) =>
              entry.id === upload ? { ...entry, error: message.error } : entry,
            );
      return uploadDraftScreenshots(model, {
        ...creation,
        screenshots,
        inlineImageUploads: {
          ...creation.inlineImageUploads,
          [upload]: message._tag === "Uploaded" ? true : message.error,
        },
      });
    }
    case "SessionExpired":
      return creation.upload === message.request
        ? { model, outMessage: OutMessage.SessionExpired() }
        : { model };
    default:
      return { model };
  }
};

const transition = (
  model: Model,
  message: Message,
): Update.ReturnWithOutMessage<Model, Message, OutMessage> => {
  if (
    "request" in message &&
    message.request !== model.request?.id &&
    !Object.values(model.edits).some(
      (draft) => draft.flight?.request === message.request,
    )
  )
    return { model };
  return Message.match<Update.ReturnWithOutMessage<Model, Message, OutMessage>>(
    message,
    {
      ChangedLayoutWidth: ({ wide }) => {
        if (model.layout.wide === wide) return { model };
        const next = { ...model, layout: { ...model.layout, wide } };
        return {
          model:
            isListVisible(model) && !isListVisible(next)
              ? {
                  ...next,
                  ...closedTaskMenus,
                  ...(next.picker?.surface === "row"
                    ? { picker: null, tagPickerError: null }
                    : {}),
                }
              : next,
        };
      },
      ToggledSplitView: () => {
        if (!model.layout.wide) return { model };
        const split = !model.layout.split;
        return {
          model: { ...model, layout: { ...model.layout, split } },
          commands: [SaveWorkspaceSplitView({ key: splitViewKey, split })],
          ...(!split && model.selectedId
            ? { outMessage: OutMessage.OpenList({ mode: "push" }) }
            : {}),
        };
      },
      FinishedSavingSplitView: () => ({ model }),
      Opened: ({ id, list, viewId, projectId, refresh }) => {
        const nextViewId = viewId ?? null;
        const nextProjectId = projectId ?? null;
        const nextList =
          nextViewId || nextProjectId
            ? "all"
            : (list ??
              (refresh || model.viewId || model.projectId
                ? defaultTaskList
                : model.list));
        const listChanged =
          nextList !== model.list ||
          nextViewId !== model.viewId ||
          nextProjectId !== model.projectId;
        let next =
          id !== model.selectedId
            ? {
                ...model,
                ...closedTaskMenus,
                selectedId: id,
                picker: null,
                attachments: Attachments.initial,
                creation: null,
                deletion: null,
                error: model.index ? null : model.error,
              }
            : refresh || listChanged
              ? {
                  ...model,
                  ...closedTaskMenus,
                  ...(model.creation ? { creation: null } : {}),
                }
              : model;
        if (listChanged) {
          const saved = Views.find(next.savedViews, nextViewId);
          next = {
            ...next,
            list: nextList,
            viewId: nextViewId,
            projectId: nextProjectId,
            filters: saved?.filters ?? taskListFilters[nextList],
            sort: saved?.sort ?? defaultTaskSort,
          };
        }
        return Update.combine(next, [
          (next) => {
            const { model, commands } = foldSavedViews(
              next,
              Views.Message.Load(),
            );
            return { model, commands };
          },
          (next) =>
            foldProjects(next, Projects.Message.Load({ refresh: false })),
          (next) =>
            id !== model.selectedId && next.deleteDialog.isOpen
              ? foldDeleteDialog(next, Dialog.Message.RequestedClose())
              : { model: next },
          (next) => ({
            model: next,
            commands:
              !refresh && !listChanged && id === null && model.selectedId
                ? [FocusList({ id: model.selectedId })]
                : [],
          }),
        ]);
      },
      GotFolderSheetMessage: ({ message }) => foldFolderSheet(model, message),
      GotAttachmentsMessage: ({ message }) =>
        message._tag === "Picked" &&
        (message.taskId !== model.selectedId || model.creation !== null)
          ? { model }
          : foldAttachments(model, message),
      CompletedAssigneeAvatarImageMount: () => ({ model }),
      FocusUpdated: () => ({ model }),
      RunLeasesRenewed: ({ leases }) => ({
        model: renewRunLeases(model, leases),
      }),
      RunExpired: ({ at }) => ({
        model: {
          ...model,
          runActivityTime: Math.max(model.runActivityTime, at),
        },
      }),
      GotActivityTooltipMessage: ({ id, message }) =>
        foldActivityTooltip(model, id, message),
      UnmountedActivityTooltip: ({ id }) => {
        const tooltip = model.activityTooltips[id];
        if (!tooltip) return { model };
        const activityTooltips = { ...model.activityTooltips };
        if (findTask(model, id)?.latestRun) {
          activityTooltips[id] = {
            ...initActivityTooltip(id),
            pendingShowVersion: tooltip.pendingShowVersion + 1,
          };
        } else {
          delete activityTooltips[id];
        }
        return { model: { ...model, activityTooltips } };
      },
      ReplicaChanged: ({ index }) => ({ model: applyIndex(model, index) }),
      ReplicaUnavailable: () => ({
        model: model.index
          ? model
          : {
              ...model,
              error: {
                message: loadError,
                announcedInCreation: model.creation !== null,
              },
            },
      }),
      Retried: () => ({
        model: {
          ...model,
          error: null,
          replicaAttempt: model.replicaAttempt + 1,
        },
        commands: [FocusRetryTarget({ inCreation: model.creation !== null })],
      }),
      OpenedCreate: ({ projectId }) => {
        if (model.creation || model.deletion) return { model };
        const next: Model = {
          ...model,
          picker: null,
          creation: {
            draft: {
              id: crypto.randomUUID(),
              title: "",
              description: "",
              status: defaultTaskStatus,
              priority: null,
              dueOn: null,
              assignee: "owner",
              projectId: projectId ?? null,
              tagIds: [],
            },
            titleEdited: false,
            initialProjectId: projectId ?? null,
            error: null,
            screenshots: [],
            inlineImageUploads: {},
            validatingScreenshots: 0,
            saved: false,
            upload: null,
          },
        };
        return foldProjects(next, Projects.Message.Load({ refresh: false }));
      },
      DismissedCreate: () =>
        model.picker?.surface === "creation" && model.picker.popover.isOpen
          ? updatePopover(model, model.picker, Popover.Message.RequestedClose())
          : transition(model, Message.ClosedCreate()),
      ClosedCreate: () => ({
        model:
          model.creation && !model.creation.saved && !writingCreation(model)
            ? { ...model, creation: null, picker: null }
            : model,
      }),
      Created: () => {
        const creation = model.creation;
        if (
          model.request ||
          !creation ||
          !model.index ||
          creation.saved ||
          creation.validatingScreenshots
        )
          return { model };
        const draft = { ...creation.draft, title: creation.draft.title.trim() };
        if (!Schema.is(TaskCreate)(draft))
          return {
            model: {
              ...model,
              creation: {
                ...creation,
                titleEdited: true,
                error: "Check the task title, due date and other fields.",
              },
            },
          };
        const result = start(
          { ...model, picker: null, creation: { ...creation, error: null } },
          {
            _tag: "Create",
            input: {
              ...draft,
              description: omitTaskImageBlocks(
                draft.description,
                draft.id,
                new Set(creation.screenshots.map((image) => image.id)),
              ),
            },
          },
        );
        return {
          model: result.model,
          commands: [FocusCreateSubmit(), ...(result.commands ?? [])],
        };
      },
      GotDraftScreenshot: ({ message }) =>
        updateDraftScreenshots(model, message),
      RetriedDraftScreenshots: () => {
        const creation = model.creation;
        return creation?.saved &&
          !creation.upload &&
          creation.screenshots.length
          ? uploadDraftScreenshots(model, {
              ...creation,
              screenshots: creation.screenshots.map((entry) => ({
                ...entry,
                error: null,
              })),
            })
          : { model };
      },
      FinishedDraftScreenshots: () =>
        model.creation?.saved && !model.creation.upload
          ? finishCreation(model, model.creation)
          : { model },
      GotFilterPopoverMessage: ({ message }) =>
        foldFilterPopover(model, message),
      OpenedFilterCategory: ({ category, focusOptions }) => {
        if (!model.filterPopover.isOpen) return { model };
        return {
          model:
            model.filterCategory === category
              ? model
              : { ...model, filterCategory: category, filterTags },
          ...(focusOptions ? { commands: [FocusFilterOptions()] } : {}),
        };
      },
      ClosedFilterCategory: () => ({
        model: { ...model, ...closedFilterOptions },
      }),
      ToggledStatusFilter: ({ value }) => ({
        model: {
          ...model,
          filters: {
            ...model.filters,
            statuses: toggleFilter(model.filters.statuses, value),
          },
        },
      }),
      ToggledPriorityFilter: ({ value }) => ({
        model: {
          ...model,
          filters: {
            ...model.filters,
            priorities: toggleFilter(model.filters.priorities, value),
          },
        },
      }),
      ToggledAssigneeFilter: ({ value }) => ({
        model: {
          ...model,
          filters: {
            ...model.filters,
            assignees: toggleFilter(model.filters.assignees, value),
          },
        },
      }),
      GotFilterTagsMessage: ({ message }) => foldFilterTags(model, message),
      ClearedFilters: () => {
        const cleared = { ...model, filters: emptyFilters };
        return model.filterPopover.isOpen
          ? foldFilterPopover(cleared, Popover.Message.RequestedClose())
          : { model: cleared, commands: [FocusFilterTrigger()] };
      },
      GotSortMenuMessage: ({ message }) => foldSortMenu(model, message),
      GotProjectMessage: ({ message }) => foldProjects(model, message),
      GotViewMessage: ({ message }) => {
        const result = foldSavedViews(model, message);
        if (
          message._tag !== "Wrote" ||
          message.id !== model.viewId ||
          model.savedViews.writes[message.id]?.input._tag !== "Save"
        )
          return result;
        const view = selectedView(result.model);
        return view && !Views.changed(view, result.model)
          ? {
              ...result,
              commands: [...(result.commands ?? []), RecoverViewFilterFocus()],
            }
          : result;
      },
      SavedViewFilters: () => {
        const view = selectedView(model);
        return view && Views.changed(view, model)
          ? foldSavedViews(
              model,
              Views.Message.Save({
                id: view.id,
                filters: model.filters,
                sort: model.sort,
              }),
            )
          : { model };
      },
      CanceledViewFilters: () => {
        const view = selectedView(model);
        return view
          ? {
              model: { ...model, filters: view.filters, sort: view.sort },
              commands: [RecoverViewFilterFocus()],
            }
          : { model };
      },
      EditedText: ({ id, field, value }) => {
        const creation = model.creation;
        if (creation?.draft.id === id)
          return creationFieldsLocked(model)
            ? { model }
            : {
                model: {
                  ...model,
                  creation: {
                    ...creation,
                    draft: { ...creation.draft, [field]: value },
                    titleEdited: creation.titleEdited || field === "title",
                  },
                },
              };
        const task = findTask(model, id);
        if (!task) return { model };
        const draft = model.edits[id] ?? Edits.init(task);
        const valid =
          field === "title"
            ? !!value.trim()
            : value.length <= taskDescriptionLimit;
        const timer = valid ? crypto.randomUUID() : null;
        const pending = { ...draft.pending };
        delete pending[field];
        return {
          model: setDraft(model, id, {
            ...draft,
            pending,
            text: { ...draft.text, [field]: { value, timer } },
          }),
          commands: timer ? [DebounceText({ id, field, timer })] : [],
        };
      },
      BlurredText: ({ id, field }) => ({
        model: flushText(model, id, field, true),
      }),
      TextDebounced: ({ id, field, timer }) => ({
        model:
          model.edits[id]?.text[field]?.timer === timer
            ? flushText(model, id, field, false)
            : model,
      }),
      LeftTaskView: () => {
        let next: Model = { ...model, picker: null };
        for (const id of Object.keys(model.edits)) {
          next = flushText(
            flushText(next, id, "title", true),
            id,
            "description",
            true,
          );
        }
        return { model: next };
      },
      RetriedEdit: ({ id }) => {
        const task = findTask(model, id);
        const next = flushText(
          flushText(model, id, "title", true),
          id,
          "description",
          true,
        );
        const draft = next.edits[id];
        if (!task || !draft?.error) return { model };
        return {
          model: setDraft(
            next,
            id,
            Edits.stage(
              task,
              {
                ...draft,
                error: null,
                revision:
                  draft.error === "conflict" ? task.revision : draft.revision,
              },
              {},
            ),
          ),
        };
      },
      DiscardedEdit: ({ id }) => ({ model: setDraft(model, id, undefined) }),
      GotPropertyPopover: ({ target, message }) =>
        updatePopover(model, target, message),
      GotPropertySearch: ({ target, message }) =>
        updateSearch(model, target, message),
      FocusedPropertyCalendar: ({ target }) => ({
        model:
          model.picker && pickerId(model.picker) === pickerId(target)
            ? { ...model, picker: { ...model.picker, calendarFocusing: false } }
            : model,
      }),
      GotPropertyCalendar: ({ target, message }) => {
        const picker = model.picker;
        if (
          !picker?.calendar ||
          !picker.popover.isOpen ||
          pickerId(picker) !== pickerId(target)
        )
          return { model };
        const result = CalendarPicker.update(picker.calendar, message);
        if (result.outMessage?._tag === "SelectedDate") {
          return chooseProperty(
            model,
            picker,
            Temporal.PlainDate.from(result.outMessage.date).toString(),
            true,
          );
        }
        return {
          model: { ...model, picker: { ...picker, calendar: result.model } },
          commands: Command.mapMessages(result.commands ?? [], (message) =>
            Message.GotPropertyCalendar({ target, message }),
          ),
        };
      },
      RequestedDelete: () => {
        const task = selectedTask(model);
        if (!task || model.request || model.creation || model.deletion)
          return { model };
        const { id, revision, title } = task;
        return foldDeleteDialog(
          {
            ...model,
            deletion: { id, revision, title, error: null, completed: false },
          },
          Dialog.Message.RequestedOpen(),
        );
      },
      ConfirmedDelete: () => {
        const { deletion } = model;
        if (
          !deletion?.revision ||
          !model.deleteDialog.isOpen ||
          model.request ||
          Edits.saving(model.edits[deletion.id]) ||
          selectedTask(model)?.revision !== deletion.revision
        )
          return { model };
        return start(
          { ...model, deletion: { ...deletion, error: null } },
          {
            _tag: "Delete",
            id: deletion.id,
            input: { revision: deletion.revision },
          },
        );
      },
      GotDeleteDialogMessage: ({ message }) => {
        if (
          message._tag === "RequestedClose" &&
          model.request?.operation._tag === "Delete"
        )
          return { model };
        const result = foldDeleteDialog(model, message);
        if (message._tag === "Unmounted" || message._tag === "FailedShowDialog")
          return { ...result, model: { ...result.model, deletion: null } };
        if (
          message._tag !== "CompletedCloseDialog" ||
          result.model.deleteDialog.isOpen
        )
          return result;
        return {
          ...result,
          model: { ...result.model, deletion: null },
          ...(model.deletion?.completed &&
          model.deletion.id === model.selectedId
            ? { outMessage: OutMessage.OpenList({ mode: "replace" }) }
            : {}),
        };
      },
      TaskDeleted: ({ id, version }) => {
        const next = {
          ...applyWrite(
            setDraft(model, id, undefined),
            "tasks",
            id,
            null,
            version,
          ),
          request: null,
        };
        return model.deletion?.id === id && model.deleteDialog.isOpen
          ? foldDeleteDialog(
              {
                ...next,
                attachments: Attachments.initial,
                deletion: { ...model.deletion, completed: true },
              },
              Dialog.Message.RequestedClose(),
            )
          : { model: next };
      },
      DeleteConflict: () => ({
        model: {
          ...model,
          request: null,
          replicaAttempt: model.replicaAttempt + 1,
          deletion: model.deletion && {
            ...model.deletion,
            revision: null,
            error: deleteConflictMessage,
          },
        },
      }),
      TaskCreated: ({ task, version }) => {
        const next = applyWrite(
          { ...model, request: null },
          "tasks",
          task.id,
          task,
          version,
        );
        const creation = model.creation;
        if (creation?.draft.id !== task.id) return { model: next };
        const images = taskImageIds(creation.draft.description, task.id);
        const screenshots = creation.screenshots.filter(({ id }) =>
          images.has(id),
        );
        return uploadDraftScreenshots(next, {
          ...creation,
          saved: true,
          screenshots,
        });
      },
      TaskSaved: ({ task, conflict, version }) => {
        const draft = model.edits[task.id];
        if (!draft) return { model };
        const next = applyWrite(model, "tasks", task.id, task, version);
        const deletion =
          model.deletion?.id === task.id &&
          model.deletion.revision === draft.revision &&
          !conflict
            ? { ...model.deletion, revision: task.revision, title: task.title }
            : model.deletion;
        return {
          model: setDraft(
            { ...next, deletion },
            task.id,
            Edits.settled(task, draft, conflict ? "conflict" : null),
          ),
        };
      },
      TagCreated: ({ tag, version }) => {
        const operation = model.request?.operation;
        const next = applyWrite(
          { ...model, request: null },
          "tags",
          tag.id,
          tag,
          version,
        );
        if (
          operation?._tag !== "AddTag" ||
          operation.skipAttachment ||
          !next.index?.tags.some(({ id }) => id === tag.id)
        )
          return { model: next };
        const creation = model.creation;
        if (creation?.draft.id === operation.id) {
          const picker = next.picker;
          const tagIds = creation.draft.tagIds;
          return {
            model: {
              ...next,
              creation: {
                ...creation,
                draft: {
                  ...creation.draft,
                  tagIds:
                    tagIds.includes(tag.id) || tagIds.length >= taskTagLimit
                      ? tagIds
                      : [...tagIds, tag.id],
                },
              },
              picker:
                picker?.id === operation.id &&
                picker.field === "tagIds" &&
                picker.search.inputValue.trim() === operation.input.name
                  ? {
                      ...picker,
                      search: {
                        ...picker.search,
                        inputValue: "",
                        maybeActiveItemIndex: Option.none(),
                      },
                    }
                  : picker,
            },
          };
        }
        const task = findTask(next, operation.id);
        if (!task) return { model: next };
        const ids = editedTask(next, task).tagIds;
        return {
          model:
            ids.includes(tag.id) || ids.length >= taskTagLimit
              ? next
              : stageEdit(next, task, { tagIds: [...ids, tag.id] }),
        };
      },
      Failed: ({ request, error }) => {
        const edit = Object.entries(model.edits).find(
          ([, draft]) => draft.flight?.request === request,
        );
        if (edit) {
          const [id, draft] = edit;
          return {
            model: setDraft(
              { ...model, replicaAttempt: model.replicaAttempt + 1 },
              id,
              Edits.rejected(
                draft,
                findTask(model, id) ? "failed" : "conflict",
              ),
            ),
          };
        }
        const operation = model.request?.operation;
        const next = { ...model, request: null };
        if (operation?._tag === "Delete" && model.deletion)
          return { model: { ...next, deletion: { ...model.deletion, error } } };
        if (operation?._tag === "Create")
          return {
            model: model.creation
              ? { ...next, creation: { ...model.creation, error } }
              : next,
          };
        if (operation?._tag !== "AddTag")
          return {
            model: {
              ...next,
              error: {
                message: error,
                announcedInCreation: false,
              },
            },
          };
        return {
          model:
            model.picker?.id === operation.id && model.picker.field === "tagIds"
              ? { ...next, tagPickerError: error }
              : next,
        };
      },
      ImageAccessDenied: ({ accountId }) =>
        accountId === model.accountId
          ? { model, outMessage: OutMessage.SessionExpired() }
          : { model },
      SessionExpired: () => ({
        model,
        outMessage: OutMessage.SessionExpired(),
      }),
    },
  );
};

const drainEdits = (model: Model): Update.Return<Model, Message> => {
  let next = model;
  const commands: Command.Command<Message>[] = [];
  const { accountId } = model;
  if (!accountId) return { model };
  for (const [id, draft] of Object.entries(model.edits)) {
    if (draft.flight || draft.error || !Edits.changed(draft.pending)) continue;
    const task = findTask(next, id);
    if (!task || task.revision !== draft.revision) {
      next = setDraft(next, id, { ...draft, error: "conflict" });
      continue;
    }
    const request = crypto.randomUUID();
    const {
      title,
      description,
      status,
      priority,
      dueOn,
      assignee,
      projectId,
      tagIds,
      revision,
    } = {
      ...task,
      ...draft.pending,
    };
    const input = {
      title,
      description,
      status,
      priority,
      dueOn,
      assignee,
      ...(projectId !== undefined ? { projectId } : {}),
      tagIds,
      revision,
    };
    next = setDraft(next, id, {
      ...draft,
      pending: {},
      flight: { request, patch: draft.pending },
    });
    commands.push(
      Request({ accountId, request, operation: { _tag: "Save", id, input } }),
    );
  }
  return { model: next, commands };
};

export const update = (model: Model, message: Message) => {
  let result = transition(model, message);
  const before = result.model;
  if (before.index !== model.index || before.filters !== model.filters) {
    const visible = visibleTasks(before);
    const isVisible = (id: string) => visible.some((task) => task.id === id);
    const picker = before.picker;
    if (picker?.surface === "row" && !isVisible(picker.id))
      result = { ...result, model: { ...before, picker: null } };
    if (
      !before.selectedId &&
      message._tag === "TaskSaved" &&
      !isVisible(message.task.id)
    ) {
      const position = visibleTasks(model).findIndex(
        ({ id }) => id === message.task.id,
      );
      if (position >= 0)
        result = {
          ...result,
          commands: [
            ...(result.commands ?? []),
            RecoverTaskRowFocus({
              rowId: (visible[position] ?? visible.at(-1))?.id ?? null,
            }),
          ],
        };
    }
  }
  if (result.outMessage?._tag === "SessionExpired") return result;
  if (
    !result.outMessage &&
    before.viewId &&
    before.savedViews.views &&
    (message._tag === "Opened" ||
      (!model.savedViews.views && before.savedViews.views)) &&
    !selectedView(before)
  )
    result = { ...result, outMessage: OutMessage.MissingView() };
  if (
    !result.outMessage &&
    before.projectId &&
    before.projects.projects &&
    (message._tag === "Opened" || !model.projects.projects) &&
    !selectedProject(before)
  )
    result = { ...result, outMessage: OutMessage.MissingView() };
  const drained = drainEdits(result.model);
  const next = drained.model;
  const commands = [...(result.commands ?? []), ...(drained.commands ?? [])];
  return { ...result, model: next, commands };
};
