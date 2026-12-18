import {
  CreationBinding,
  creationError,
  creationHeaders,
} from "./creation-destination.ts";
import { checkReplicaAccess } from "./browser-replica-caches.ts";
import { readSessionChange } from "./browser-session-change.ts";
import {
  ItemSource,
  editorHeaders,
  sameItemSource,
} from "./item-sync-contract.ts";
import { onScopeRevoked, replicaScope, scopeRevoked } from "./replica-scope.ts";
import { Dialog, DropdownMenu } from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import { Command, Render, Update } from "foldkit";
import { focus } from "foldkit/dom";
import { defineMessageUnion } from "foldkit/message";
import { ItemEdge } from "./item-relations-contract.ts";
import { TaskRelation } from "./item-relationships.ts";
import { RelationMembers } from "./item-membership.ts";
import { ItemId, Tag, TagCreate, tagsApi } from "./items-contract.ts";
import { clearTagChoice, createTagPrefix, tagChoices } from "./tag-picker.ts";
import { mergeById } from "./replica-records.ts";
import { refreshItems } from "./item-replica.ts";
import * as Edits from "./task-edits.ts";
import { isTaskSavedView, SavedView } from "./saved-views-contract.ts";
import * as Views from "./task-views.ts";
import * as Projects from "./task-projects.ts";
import { defaultTaskSort, TaskSort } from "./task-views-contract.ts";
import {
  calendarChoice,
  clearChoice,
  DropdownTarget,
  initPicker,
  Picker,
  pickerId,
  PickerTarget,
  PopoverTarget,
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
  filtersForWorkspace,
  Filters,
  taskPredicate,
  DependencyState,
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
  destination: Schema.optionalKey(CreationBinding),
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
  Schema.TaggedStruct("Create", {
    input: TaskCreate,
    destination: Schema.optionalKey(CreationBinding),
  }),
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
export const creationTitleId = "task-create-title-input";
export const creationSubmitId = "task-create-submit";
export const deleteDialogId = "task-delete-dialog";
export const deleteTaskButtonId = "task-delete-button";
export const deleteConflictMessage =
  "The task changed. Close this dialog and review the latest task before deleting it.";
const filterMenu = DropdownMenu.init({ id: "task-filters" });
const splitViewKey = "orumai.tasks.splitView";
const sortMenu = DropdownMenu.SingleSelect.init({ id: "task-sort" });
const closedTaskMenus = {
  filterMenu,
  sortMenu,
};
export const taskSortMenu =
  DropdownMenu.SingleSelect.create<typeof TaskSort.Type>();
const WriteVersions = Schema.Record(ItemId, TaskSnapshot.fields.version);
const emptyWriteVersions = { tasks: {}, tags: {} };
const loadError = "Could not load tasks. Try again.";
export const Model = Schema.Struct({
  accountId: Schema.NullOr(Schema.String),
  source: Schema.optionalKey(ItemSource),
  writeVersions: Schema.Struct({ tasks: WriteVersions, tags: WriteVersions }),
  index: Schema.NullOr(TaskSnapshot),
  layout: WorkspaceLayout,
  folderSheet: Dialog.Model,
  list: TaskList,
  viewId: Schema.NullOr(ItemId),
  savedViews: Views.Model,
  viewDraftBase: Schema.NullOr(SavedView),
  projectId: Schema.NullOr(ItemId),
  projects: Projects.Model,
  selectedId: Schema.NullOr(ItemId),
  edits: Schema.Record(Schema.String, Edits.Draft),
  picker: Schema.NullOr(Picker),
  tagPickerError: Schema.NullOr(Schema.String),
  attachments: Attachments.Model,
  creation: Schema.NullOr(Creation),
  deleteDialogOpen: Schema.Boolean,
  deletion: Schema.NullOr(
    Schema.Struct({
      id: ItemId,
      revision: Schema.NullOr(ItemId),
      title: Schema.String,
      error: Schema.NullOr(Schema.String),
      completed: Schema.Boolean,
    }),
  ),
  filterMenu: DropdownMenu.Model,
  filters: Filters,
  relationMembers: Schema.NullOr(RelationMembers),
  dependencyEdges: Schema.NullOr(Schema.Array(ItemEdge)),
  sort: TaskSort,
  sortMenu: DropdownMenu.SingleSelect.Model,
  request: Schema.NullOr(
    Schema.Struct({ id: Schema.String, operation: Operation }),
  ),
  runActivityTime: Schema.Number,
  runLeaseExpiries: Schema.Record(Schema.String, Schema.Int),
  error: Schema.NullOr(
    Schema.Struct({
      message: Schema.String,
      announcedInCreation: Schema.Boolean,
    }),
  ),
});
export type Model = typeof Model.Type;
const hasDraftChanges = (edit: Edits.Draft) =>
  edit.flight !== null ||
  Edits.changed(edit.pending) ||
  Object.keys(edit.text).length > 0;

export const hasUnsavedSelectedTask = (model: Model) => {
  if (!model.selectedId) return false;
  const draft = model.edits[model.selectedId];
  return (
    Boolean(draft && hasDraftChanges(draft)) ||
    (model.attachments.taskId === model.selectedId &&
      model.attachments.pending.length > 0)
  );
};

export const hasUnsavedProject = (model: Model) => {
  const form = model.projects.form;
  if (!form) return false;
  const project = Projects.find(model.projects, form.id);
  return (
    form.fields.name !== (project?.name ?? "") ||
    form.fields.description !== (project?.description ?? "") ||
    form.fields.repositoryUrl !== (project?.repositoryUrl ?? "") ||
    form.fields.baseBranch !== (project?.baseBranch ?? "main")
  );
};

export const hasUnsavedChanges = (model: Model) => {
  const { creation, edits, attachments, savedViews } = model;
  const rename = savedViews.rename;
  const draft = creation?.draft;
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
    Object.values(edits).some(hasDraftChanges) ||
    attachments.pending.length > 0 ||
    viewChanged(model) ||
    (rename !== null && rename.name !== rename.view.name) ||
    hasUnsavedProject(model)
  );
};
export const initial: Model = {
  accountId: null,
  writeVersions: emptyWriteVersions,
  index: null,
  layout: { wide: false, split: false },
  folderSheet: Dialog.init({ id: "task-views" }),
  list: defaultTaskList,
  viewId: null,
  savedViews: Views.initial,
  viewDraftBase: null,
  projectId: null,
  projects: Projects.initial,
  selectedId: null,
  edits: {},
  picker: null,
  tagPickerError: null,
  attachments: Attachments.initial,
  creation: null,
  deleteDialogOpen: false,
  deletion: null,
  ...closedTaskMenus,
  filters: taskListFilters[defaultTaskList],
  relationMembers: null,
  dependencyEdges: null,
  sort: defaultTaskSort,
  request: null,
  runActivityTime: 0,
  runLeaseExpiries: {},
  error: null,
};

export const init = (accountId?: string): Model => ({
  ...initial,
  accountId: accountId ?? null,
  layout: readWorkspaceLayout(splitViewKey),
});

export const isListVisible = (model: Model) =>
  model.selectedId === null || isWorkspaceSplit(model.layout);

export const bindSource = (
  model: Model,
  accountId: string,
  source?: ItemSource,
): Model =>
  !source || sameItemSource(model.source, source)
    ? model
    : {
        ...(model.source || !model.accountId ? init(accountId) : model),
        source,
      };

export const Message = defineMessageUnion({
  Opened: { ...TaskRoute.fields, refresh: Schema.Boolean },
  OpenedDetail: { id: ItemId },
  LeftDetail: {},
  ...workspaceLayoutMessages,
  ToggledSplitView: {},
  GotFolderSheetMessage: { message: Dialog.Message },
  GotAttachmentsMessage: { message: Attachments.Message },
  FocusUpdated: {},
  Retried: {},
  IndexChanged: { index: TaskSnapshot },
  IndexUnavailable: {},
  RunExpired: { at: Schema.Number },
  RunLeasesRenewed: { leases: TaskRunLeases },
  OpenedCreate: { projectId: Schema.optionalKey(ItemId) },
  ClosedCreate: {},
  Created: {},
  SubmittedToWorkspace: {
    destination: CreationBinding,
    projectId: Schema.NullOr(ItemId),
    tagIds: Schema.Array(ItemId),
    prerequisiteFor: Schema.optionalKey(ItemId),
  },
  DismissedCreate: {},
  GotDraftScreenshot: { message: Attachments.Message },
  RetriedDraftScreenshots: {},
  FinishedDraftScreenshots: {},
  ChangedFilterMenu: { open: Schema.Boolean },
  ToggledStatusFilter: { value: TaskStatus },
  ToggledPriorityFilter: { value: TaskPriority },
  ToggledAssigneeFilter: { value: TaskAssignee },
  ToggledTagFilter: {
    value: ItemId,
    workspaceId: Schema.optionalKey(ItemSource.fields.workspaceId),
  },
  UpdatedRelationMembers: {
    members: Schema.NullOr(RelationMembers),
    edges: Schema.NullOr(Schema.Array(ItemEdge)),
  },
  SelectedRelation: {
    id: Schema.NullOr(ItemId),
    workspaceId: Schema.optionalKey(ItemSource.fields.workspaceId),
    relationType: Schema.optionalKey(TaskRelation),
  },
  SelectedDependencyState: { value: Schema.NullOr(DependencyState) },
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
  PickedPropertyOption: {
    target: DropdownTarget,
    value: Schema.String,
  },
  ChangedPropertyPicker: { target: PopoverTarget, open: Schema.Boolean },
  QueriedTagPicker: { target: PopoverTarget, query: Schema.String },
  PickedTagOption: { target: PopoverTarget, value: Schema.String },
  PickedDatePreset: { target: PopoverTarget, value: Schema.String },
  PickedPropertyDate: {
    target: PickerTarget,
    date: Schema.String,
  },
  RequestedDelete: {},
  ConfirmedDelete: {},
  DismissedDeleteDialog: {},
  ClosedDeleteDialog: {},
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

const draftBase = (model: Model) => {
  const view = model.viewDraftBase;
  return view && isTaskSavedView(view) ? view : undefined;
};

export const viewChanged = (model: Model) => {
  const base = draftBase(model);
  return !!base && Views.changed(Views.options(base), model);
};

export const selectedView = (model: Model) =>
  Views.find(model.savedViews, model.viewId) ??
  (viewChanged(model) ? draftBase(model) : undefined);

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
  const result = Projects.update(
    model.projects,
    message,
    model.accountId,
    model.source,
  );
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

const applySavedViews = Update.foldChild({
  update: Views.update,
  read: (model: Model) => Option.some(model.savedViews),
  write: (model, savedViews) => {
    const next = { ...model, savedViews };
    if (viewChanged(model)) return next;
    const view = Views.find(savedViews, model.viewId);
    return {
      ...next,
      viewDraftBase: view ?? null,
      ...(view && Views.options(view)),
    };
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
          ? foldFolderSheet(model, Dialog.Message.RequestedClose())
          : { model };
      return { ...result, outMessage: OutMessage.ViewOutcome({ outcome }) };
    },
});

const foldSavedViews = (model: Model, message: Views.Message) =>
  model.accountId
    ? applySavedViews(model, {
        accountId: model.accountId,
        viewId: model.viewId,
        message,
      })
    : { model };

export const toAttachmentsMessage = (
  message: typeof Attachments.Message.Type,
) => Message.GotAttachmentsMessage({ message });

const foldAttachments = (accountId?: string, source?: ItemSource) =>
  Update.foldChild({
    update: (
      model: typeof Attachments.Model.Type,
      message: typeof Attachments.Message.Type,
    ) => Attachments.update(model, message, accountId, source),
    read: (model: Model) => Option.some(model.attachments),
    write: (model, attachments) => ({ ...model, attachments }),
    toParentMessage: toAttachmentsMessage,
    foldOutMessage: () => (model) => ({
      model,
      outMessage: OutMessage.SessionExpired(),
    }),
  });

export const toFolderSheetMessage = (message: typeof Dialog.Message.Type) =>
  Message.GotFolderSheetMessage({ message });
export const closeFolderSheet = () =>
  toFolderSheetMessage(Dialog.Message.RequestedClose());

const foldFolderSheet = Update.foldChild({
  update: Dialog.update,
  read: (model: Model) => Option.some(model.folderSheet),
  write: (model, folderSheet) => ({ ...model, folderSheet }),
  toParentMessage: toFolderSheetMessage,
  foldOutMessage: () => (model) => ({ model }),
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

const FocusFilterTrigger = Command.define("FocusTaskFilterTrigger", {
  messages: [Message.FocusUpdated],
  execute: focus(`#${DropdownMenu.buttonId(filterMenu.id)}`, {
    preventScroll: true,
  }).pipe(Effect.ignore, Effect.as(Message.FocusUpdated())),
});

const RecoverViewFilterFocus = Command.define("RecoverTaskViewFilterFocus", {
  messages: [Message.FocusUpdated],
  execute: Render.afterCommit.pipe(
    Effect.andThen(
      Effect.sync(() => {
        if (document.activeElement === document.body)
          document
            .getElementById(DropdownMenu.buttonId(filterMenu.id))
            ?.focus();
        return Message.FocusUpdated();
      }),
    ),
  ),
});

export const FocusList = Command.define("FocusTaskList", {
  args: { id: ItemId, workspaceId: Schema.optionalKey(Schema.String) },
  messages: [Message.FocusUpdated],
  execute: ({ id, workspaceId }) => {
    const key = workspaceId ? `${workspaceId}/${id}` : id;
    const list = ".tasks-workspace:not([data-panel]) .task-list";
    return focus(`${list} [data-task-id="${key}"]`, {
      preventScroll: true,
    }).pipe(
      Effect.catch(() => focus(list, { preventScroll: true })),
      Effect.ignore,
      Effect.as(Message.FocusUpdated()),
    );
  },
});

const RecoverTaskRowFocus = Command.define("RecoverTaskRowFocus", {
  args: { rowId: Schema.NullOr(Schema.String) },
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

const RetryTaskIndex = Command.define("RetryTaskIndex", {
  args: { accountId: Schema.NullOr(Schema.String), inCreation: Schema.Boolean },
  messages: [Message.FocusUpdated],
  execute: ({ accountId, inCreation }) =>
    Effect.sync(() => {
      if (accountId) refreshItems(accountId);
    }).pipe(
      Effect.andThen(
        focus(
          inCreation
            ? `#${creationTitleId}`
            : ".tasks-workspace.workspace-stacked > .workspace-header",
          { preventScroll: true },
        ),
      ),
      Effect.ignore,
      Effect.as(Message.FocusUpdated()),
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
    source: Schema.optionalKey(ItemSource),
    epoch: Schema.NullOr(Schema.String),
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
  execute: ({ accountId, source, epoch, request, operation }) =>
    Effect.tryPromise(async (lifetime) => {
      const scope = source && replicaScope(accountId, source);
      const controller = new AbortController();
      const signal = AbortSignal.any([lifetime, controller.signal]);
      const stop = scope
        ? onScopeRevoked(scope, () => controller.abort())
        : () => {};
      const check = () => {
        signal.throwIfAborted();
        if (epoch !== readSessionChange() || (scope && scopeRevoked(scope)))
          throw new Error("Workspace access changed");
      };
      try {
        check();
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
            ...editorHeaders(source),
            "content-type": "application/json",
            ...(operation._tag === "Create"
              ? creationHeaders(operation.destination)
              : {}),
            "x-effect-auth-csrf": "1",
          },
          body: JSON.stringify(operation.input),
        });
        check();
        checkReplicaAccess(response, accountId, source);
        if (response.status === 401 || response.status === 403)
          return Message.SessionExpired({ request });
        const version = responseVersion(response);
        const conflict = response.status === 409;
        if (operation._tag === "Delete") {
          if (conflict) return Message.DeleteConflict({ request });
          if (response.status === 204 || response.status === 404)
            return Message.TaskDeleted({ request, id: operation.id, version });
        }
        if (!response.ok && operation._tag === "Create")
          return Message.Failed({
            request,
            error: await creationError(
              response,
              "Could not add the task. Try again.",
            ),
          });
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
      } finally {
        stop();
      }
    }).pipe(
      // The write and workspace notification may arrive in either order.
      // Check the shared feed after conflicts and interrupted responses too.
      Effect.ensuring(
        Effect.sync(() => {
          if (epoch === readSessionChange())
            refreshItems(
              accountId,
              operation._tag === "Create"
                ? (operation.destination ?? source)
                : source,
            );
        }),
      ),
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
    commands: [
      Request({
        accountId: model.accountId,
        ...(model.source &&
        !(
          operation._tag === "Create" &&
          operation.destination?.initial === false
        )
          ? { source: model.source }
          : {}),
        epoch: readSessionChange(),
        request: id,
        operation,
      }),
    ],
  };
};

export const selectedTask = (model: Model) =>
  model.index?.tasks.find((task) => task.id === model.selectedId) ?? null;

const priorityRank = { "": 0, low: 1, medium: 2, high: 3, urgent: 4 };
export const matchingTasks = ({
  index,
  filters,
  projectId,
  relationMembers,
  dependencyEdges,
}: Model) => {
  const tasks = index?.tasks ?? [];
  const matches = taskPredicate(
    filters,
    tasks,
    relationMembers,
    dependencyEdges,
  );
  return tasks.filter(
    (task) =>
      (!projectId ||
        (task.projectId === projectId &&
          activeTaskStatuses.some((status) => status === task.status))) &&
      matches(task),
  );
};

export const compareTasks = (sort: Model["sort"], left: Task, right: Task) => {
  if (sort === "priority") {
    const order =
      priorityRank[right.priority ?? ""] - priorityRank[left.priority ?? ""];
    if (order) return order;
  }
  if (sort === "due") {
    const order = (left.dueOn ?? "9999-99-99").localeCompare(
      right.dueOn ?? "9999-99-99",
    );
    if (order) return order;
  }
  return right.updatedAt - left.updatedAt || right.id.localeCompare(left.id);
};

export const visibleTasks = (model: Model) => {
  const filters = filtersForWorkspace(model.filters, model.source);
  return filters
    ? matchingTasks({ ...model, filters }).sort((left, right) =>
        compareTasks(model.sort, left, right),
      )
    : [];
};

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

const flushTask = (model: Model, id: string) =>
  flushText(flushText(model, id, "title", true), id, "description", true);

// The same editor can be selected without navigating the Tasks collection.
const selectTaskDetail = (model: Model, id: string | null): Model => {
  if (model.selectedId === id) return model;
  return {
    ...(model.selectedId ? flushTask(model, model.selectedId) : model),
    selectedId: id,
    picker: null,
    tagPickerError: null,
    attachments: Attachments.initial,
    deleteDialogOpen: false,
    deletion: null,
    error: model.index ? null : model.error,
  };
};

const changePicker = (
  model: Model,
  target: PopoverTarget,
  open: boolean,
  calendarOpen = false,
): Update.Return<Model, Message> => {
  const picker = model.picker;
  if (!open) {
    if (!picker?.open || pickerId(picker) !== pickerId(target))
      return { model };
    return {
      model: { ...model, picker: { ...picker, open: false, query: "" } },
    };
  }
  if (
    (!draftForPicker(model, target) && !taskForPicker(model, target)) ||
    (target.surface === "creation" && creationFieldsLocked(model))
  )
    return { model };
  return {
    model: {
      ...model,
      tagPickerError: null,
      picker: { ...initPicker(target), calendarOpen },
    },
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

const chooseTag = (
  model: Model,
  picker: Picker,
  value: string,
): Update.Return<Model, Message> => {
  const task = taskForPicker(model, picker);
  const current =
    draftForPicker(model, picker)?.draft ?? (task && editedTask(model, task));
  if (
    !current ||
    (picker.surface === "creation" && creationFieldsLocked(model))
  )
    return { model };
  const { id } = picker;
  const { choices } = tagChoices(
    picker.query,
    current.tagIds,
    model.index?.tags ?? [],
  );
  if (
    value !== clearTagChoice &&
    !choices.some(({ id, disabled }) => id === value && !disabled)
  )
    return { model };
  if (value.startsWith(createTagPrefix)) {
    if (model.request) return { model };
    return start(
      { ...model, tagPickerError: null },
      {
        _tag: "AddTag",
        id,
        input: { name: value.slice(createTagPrefix.length) },
      },
    );
  }
  const clearing = value === clearTagChoice;
  const tagIds = clearing ? [] : toggleFilter(current.tagIds, value);
  const request = model.request;
  const cancelAttachment =
    clearing &&
    request?.operation._tag === "AddTag" &&
    request.operation.id === id;
  const next = cancelAttachment
    ? {
        ...model,
        request: {
          ...request,
          operation: { ...request.operation, skipAttachment: true },
        },
      }
    : model;
  return { model: stageProperty(next, picker, { tagIds }) };
};

type Collection = "tasks" | "tags";
type Snapshot = typeof TaskSnapshot.Type;

// A write confirms one record at its D1 version. Keep it visible while the
// shared item feed catches up, without advancing the collection version.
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
    filters: model.viewId
      ? model.filters
      : {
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

// A project can still have recent activity after every task is completed.
export const recentProjectRuns = (model: Model) => {
  if (!model.projectId || !model.index) return [];
  return model.index.tasks
    .flatMap((task) => {
      if (task.projectId !== model.projectId) return [];
      const run = taskRunActivity(model, task);
      return run ? [{ task, run }] : [];
    })
    .sort((a, b) => b.run.updatedAt - a.run.updatedAt)
    .slice(0, 5);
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

const submitCreation = (
  model: Model,
  context?: Extract<Message, { _tag: "SubmittedToWorkspace" }>,
): Update.Return<Model, Message> => {
  const creation = model.creation;
  if (
    model.request ||
    !creation ||
    (!context && !model.index) ||
    creation.saved ||
    creation.validatingScreenshots
  )
    return { model };
  const draft = {
    ...creation.draft,
    title: creation.draft.title.trim(),
    ...(context
      ? {
          projectId: context.projectId,
          tagIds: context.tagIds,
          ...(context.prerequisiteFor
            ? { prerequisiteFor: context.prerequisiteFor }
            : {}),
        }
      : {}),
  };
  if (
    context?.destination.initial === false &&
    (creation.screenshots.length || draft.assignee === "oru")
  )
    return {
      model: {
        ...model,
        creation: {
          ...creation,
          error:
            "Remove the screenshots or Oru assignment to create this task in the selected workspace.",
        },
      },
    };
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
    {
      ...model,
      picker: null,
      creation: {
        ...creation,
        error: null,
        ...(context ? { destination: context.destination } : {}),
      },
    },
    {
      _tag: "Create",
      ...(context ? { destination: context.destination } : {}),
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
          epoch: readSessionChange(),
          ...(model.accountId ? { accountId: model.accountId } : {}),
          ...(model.source ? { source: model.source } : {}),
          ...(creation.destination
            ? { destination: creation.destination }
            : {}),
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
      OpenedDetail: ({ id }) => ({ model: selectTaskDetail(model, id) }),
      LeftDetail: () => ({ model: selectTaskDetail(model, null) }),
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
        let next = selectTaskDetail(model, id);
        if (next !== model || refresh || listChanged)
          next = { ...next, ...closedTaskMenus };
        if (listChanged) {
          const saved = Views.find(next.savedViews, nextViewId);
          next = {
            ...next,
            list: nextList,
            viewId: nextViewId,
            projectId: nextProjectId,
            viewDraftBase: saved ?? null,
            ...(saved
              ? Views.options(saved)
              : {
                  filters: taskListFilters[nextList],
                  sort: defaultTaskSort,
                }),
          };
        }
        if (refresh || listChanged || id !== null || !model.selectedId)
          return { model: next };
        return {
          model: next,
          commands: [FocusList({ id: model.selectedId })],
        };
      },
      GotFolderSheetMessage: ({ message }) => foldFolderSheet(model, message),
      GotAttachmentsMessage: ({ message }) =>
        message._tag === "Picked" &&
        (message.taskId !== model.selectedId || model.creation !== null)
          ? { model }
          : foldAttachments(model.accountId ?? undefined, model.source)(
              model,
              message,
            ),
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
      IndexChanged: ({ index }) => ({ model: applyIndex(model, index) }),
      IndexUnavailable: () => ({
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
        },
        commands: [
          RetryTaskIndex({
            accountId: model.accountId,
            inCreation: model.creation !== null,
          }),
        ],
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
        return { model: next };
      },
      DismissedCreate: () =>
        model.picker?.surface === "creation" && model.picker.open
          ? changePicker(model, model.picker, false)
          : transition(model, Message.ClosedCreate()),
      ClosedCreate: () => ({
        model:
          model.creation && !model.creation.saved && !writingCreation(model)
            ? { ...model, creation: null, picker: null }
            : model,
      }),
      Created: () => submitCreation(model),
      SubmittedToWorkspace: (context) => submitCreation(model, context),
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
      ChangedFilterMenu: ({ open }) => ({
        model: { ...model, filterMenu: { ...model.filterMenu, isOpen: open } },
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
      ToggledTagFilter: ({ value, workspaceId }) => {
        if (!workspaceId)
          return {
            model: {
              ...model,
              filters: {
                ...model.filters,
                tagIds: toggleFilter(model.filters.tagIds, value),
              },
            },
          };
        const { workspaceTags = [], ...filters } = model.filters;
        const remaining = workspaceTags.filter(
          (tag) => tag.workspaceId !== workspaceId || tag.id !== value,
        );
        const next =
          remaining.length === workspaceTags.length
            ? [...workspaceTags, { workspaceId, id: value }]
            : remaining;
        return {
          model: {
            ...model,
            filters: next.length
              ? { ...filters, workspaceTags: next }
              : filters,
          },
        };
      },
      UpdatedRelationMembers: ({ members, edges }) => ({
        model: { ...model, relationMembers: members, dependencyEdges: edges },
      }),
      SelectedDependencyState: ({ value }) => {
        const { dependencyState, ...filters } = model.filters;
        if ((dependencyState ?? null) === value) return { model };
        return {
          model: {
            ...model,
            filters: value ? { ...filters, dependencyState: value } : filters,
          },
        };
      },
      SelectedRelation: ({ id, relationType, workspaceId }) => {
        const {
          relatedTo,
          relatedWorkspaceId,
          relationType: previous,
          ...filters
        } = model.filters;
        if (
          (relatedTo ?? null) === id &&
          previous === relationType &&
          relatedWorkspaceId === workspaceId
        )
          return { model };
        return {
          model: {
            ...model,
            filters: id
              ? {
                  ...filters,
                  relatedTo: id,
                  ...(workspaceId ? { relatedWorkspaceId: workspaceId } : {}),
                  ...(relationType ? { relationType } : {}),
                }
              : filters,
          },
        };
      },
      ClearedFilters: () => ({
        model: { ...model, filterMenu, filters: emptyFilters },
        ...(model.filterMenu.isOpen
          ? {}
          : { commands: [FocusFilterTrigger()] }),
      }),
      GotSortMenuMessage: ({ message }) => foldSortMenu(model, message),
      GotProjectMessage: ({ message }) => foldProjects(model, message),
      GotViewMessage: ({ message }) => {
        const result = foldSavedViews(model, message);
        if (
          message._tag !== "Wrote" ||
          !message.view ||
          !isTaskSavedView(message.view) ||
          message.id !== model.viewId
        )
          return result;
        const write = model.savedViews.writes[message.id];
        if (write?.request !== message.request) return result;
        const { input } = write;
        if (
          input._tag === "Rename" &&
          input.revision === model.viewDraftBase?.revision &&
          viewChanged(model)
        )
          return {
            ...result,
            model: { ...result.model, viewDraftBase: message.view },
          };
        if (input._tag !== "Save") return result;
        // User changes made after submitting still belong to the revision
        // returned by this write. A newer catalog entry must not replace them.
        const editedWhileSaving = Views.changed(input, model);
        const latest = Views.find(result.model.savedViews, message.id);
        return editedWhileSaving
          ? {
              ...result,
              model: {
                ...result.model,
                viewDraftBase: message.view,
                filters: model.filters,
                sort: model.sort,
              },
            }
          : {
              ...result,
              model: {
                ...result.model,
                viewDraftBase: latest ?? null,
                ...Views.options(latest ?? message.view),
              },
              commands: [...(result.commands ?? []), RecoverViewFilterFocus()],
            };
      },
      SavedViewFilters: () => {
        const view = draftBase(model);
        return view && viewChanged(model)
          ? foldSavedViews(
              model,
              Views.Message.Save({
                id: view.id,
                revision: view.revision,
                filters: model.filters,
                sort: model.sort,
              }),
            )
          : { model };
      },
      CanceledViewFilters: () => {
        const view = Views.find(model.savedViews, model.viewId);
        return {
          model: {
            ...model,
            viewDraftBase: view ?? null,
            ...(view
              ? Views.options(view)
              : {
                  filters: taskListFilters[model.list],
                  sort: defaultTaskSort,
                }),
          },
          commands: [RecoverViewFilterFocus()],
        };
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
        let next: Model = {
          ...model,
          picker: null,
          deleteDialogOpen: false,
          deletion: null,
        };
        for (const id of Object.keys(model.edits)) next = flushTask(next, id);
        return { model: next };
      },
      RetriedEdit: ({ id }) => {
        const task = findTask(model, id);
        const next = flushTask(model, id);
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
      PickedPropertyOption: ({ target, value }) => {
        if (target.surface === "creation" && creationFieldsLocked(model))
          return { model };
        const selection = value || null;
        let patch: Edits.Patch;
        switch (target.field) {
          case "status":
            if (!Schema.is(TaskStatus)(value)) return { model };
            patch = { status: value };
            break;
          case "priority":
            if (!Schema.is(TaskPriority)(selection)) return { model };
            patch = { priority: selection };
            break;
          case "assignee":
            if (
              !Schema.is(TaskAssignee)(selection) ||
              (selection === "oru" && model.source?.initial === false)
            )
              return { model };
            patch = { assignee: selection };
            break;
          case "projectId":
            if (selection && !Projects.find(model.projects, selection))
              return { model };
            patch = { projectId: selection };
            break;
        }
        return { model: stageProperty(model, target, patch) };
      },
      ChangedPropertyPicker: ({ target, open }) =>
        changePicker(model, target, open),
      QueriedTagPicker: ({ target, query }) => {
        const picker = model.picker;
        return picker?.open &&
          picker.field === "tagIds" &&
          pickerId(picker) === pickerId(target)
          ? {
              model: {
                ...model,
                picker: { ...picker, query },
                tagPickerError: null,
              },
            }
          : { model };
      },
      PickedTagOption: ({ target, value }) => {
        const picker = model.picker;
        return picker?.open &&
          picker.field === "tagIds" &&
          pickerId(picker) === pickerId(target)
          ? chooseTag(model, picker, value)
          : { model };
      },
      PickedDatePreset: ({ target, value }) => {
        if (
          target.field !== "dueOn" ||
          (target.surface === "creation" && creationFieldsLocked(model))
        )
          return { model };
        if (value === calendarChoice)
          return changePicker(model, target, true, true);
        const dueOn = value === clearChoice ? null : value;
        return dueOn === null || Schema.is(TaskDate)(dueOn)
          ? { model: stageProperty(model, target, { dueOn }) }
          : { model };
      },
      PickedPropertyDate: ({ target, date }) => {
        const picker = model.picker;
        if (
          !picker?.calendarOpen ||
          !picker.open ||
          pickerId(picker) !== pickerId(target) ||
          !Schema.is(TaskDate)(date)
        )
          return { model };
        const next = stageProperty(model, picker, { dueOn: date });
        return changePicker(next, picker, false);
      },
      RequestedDelete: () => {
        const task = selectedTask(model);
        if (!task || model.request || model.creation || model.deletion)
          return { model };
        const { id, revision, title } = task;
        return {
          model: {
            ...model,
            deleteDialogOpen: true,
            deletion: { id, revision, title, error: null, completed: false },
          },
        };
      },
      ConfirmedDelete: () => {
        const { deletion } = model;
        if (
          !deletion?.revision ||
          !model.deleteDialogOpen ||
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
      DismissedDeleteDialog: () => ({
        model:
          model.deleteDialogOpen && model.request?.operation._tag !== "Delete"
            ? { ...model, deleteDialogOpen: false }
            : model,
      }),
      ClosedDeleteDialog: () => {
        if (model.deleteDialogOpen || !model.deletion) return { model };
        return {
          model: { ...model, deletion: null },
          ...(model.deletion.completed && model.deletion.id === model.selectedId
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
        return model.deletion?.id === id && model.deleteDialogOpen
          ? {
              model: {
                ...next,
                attachments: Attachments.initial,
                deleteDialogOpen: false,
                deletion: { ...model.deletion, completed: true },
              },
            }
          : { model: next };
      },
      DeleteConflict: () => ({
        model: {
          ...model,
          request: null,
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
              model,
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
      Request({
        accountId,
        ...(next.source ? { source: next.source } : {}),
        epoch: readSessionChange(),
        request,
        operation: { _tag: "Save", id, input },
      }),
    );
  }
  return { model: next, commands };
};

export const update = (model: Model, message: Message) => {
  let result = transition(model, message);
  const before = result.model;
  if (
    before.index !== model.index ||
    before.filters !== model.filters ||
    before.relationMembers !== model.relationMembers ||
    before.dependencyEdges !== model.dependencyEdges
  ) {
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
      const target = (visible[position] ?? visible.at(-1))?.id;
      if (position >= 0)
        result = {
          ...result,
          commands: [
            ...(result.commands ?? []),
            RecoverTaskRowFocus({
              rowId:
                target && before.source?.initial === false
                  ? `${before.source.workspaceId}/${target}`
                  : (target ?? null),
            }),
          ],
        };
    }
  }
  if (result.outMessage?._tag === "SessionExpired") return result;
  if (
    !result.outMessage &&
    before.viewId &&
    message._tag === "GotViewMessage" &&
    message.message._tag === "Loaded" &&
    message.message.request === model.savedViews.load &&
    message.message.views !== null &&
    !selectedView(result.model)
  )
    result = { ...result, outMessage: OutMessage.MissingView() };
  if (
    !result.outMessage &&
    before.projectId &&
    message._tag === "GotProjectMessage" &&
    message.message._tag === "Loaded" &&
    message.message.request === model.projects.load &&
    message.message.projects !== null &&
    (message.message.itemVersion === null ||
      message.message.itemVersion >= (model.projects.itemVersion ?? 0)) &&
    !selectedProject(before)
  )
    result = { ...result, outMessage: OutMessage.MissingView() };
  const drained = drainEdits(result.model);
  const next = drained.model;
  const commands = [...(result.commands ?? []), ...(drained.commands ?? [])];
  return { ...result, model: next, commands };
};
