import { documentTypography, trashIconPaths } from "@orumai/ui";
import {
  alert,
  AlertDialog,
  alertDialogConfig,
  button,
  dialogFooterClassName,
  nativeSelect,
  outlineIcon,
  PlaceLayerContent,
  spinnerIcon,
} from "@orumai/ui/effect";
import { Effect, Layer, Schema } from "effect";
import { Mount, UiSchema } from "effect/ui";
import { BrowserHost, Html } from "effect/ui/html";
import { CustomElement } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import { mailMessageLink, mailRouteFor } from "./inbox-contract.ts";
import { creationProblems, privateAudience } from "./creation-destination.ts";
import { Draft, selected as selectedWorkspace } from "./creation-draft.ts";
import { Tag } from "./items-contract.ts";
import { markdownEditor } from "./markdown-editor-contract.ts";
import { SelfProfile } from "./people-contract.ts";
import * as Attachments from "./task-attachments.ts";
import { taskAttachmentsApi } from "./task-attachment-contract.ts";
import {
  ConfirmedDescription,
  RenderTaskDescription,
} from "./task-description-images.ts";
import { saving } from "./task-edits.ts";
import { taskProperty, type ViewInputs } from "./task-properties-view.ts";
import { TaskRun } from "./task-run-contract.ts";
import { latestRunDetails } from "./task-run-view.ts";
import {
  taskDescriptionLimit,
  defaultTaskStatus,
  Task,
  taskTitleLimit,
} from "./tasks-contract.ts";
import * as Tasks from "./tasks.ts";
import { sortedTags } from "./task-list-workspaces.ts";
import { workspaceSourceLabel } from "./workspace.ts";

const TaskDocument = Schema.Struct({
  id: Task.fields.id,
  title: Schema.String,
  description: Task.fields.description,
  status: Task.fields.status,
  priority: Task.fields.priority,
  assignee: Task.fields.assignee,
  projectId: Task.fields.projectId,
  dueOn: Task.fields.dueOn,
  tagIds: Task.fields.tagIds,
  revision: Schema.optionalKey(Task.fields.revision),
});

const DocumentInputs = {
  task: TaskDocument,
  source: Tasks.Model.fields.source,
  owner: Schema.NullOr(SelfProfile),
  ownerEmail: Schema.String,
  sharedDestination: Schema.Boolean,
  hiddenTaskFields: Schema.Struct({
    priority: Schema.Boolean,
    dueOn: Schema.Boolean,
  }),
  tags: Schema.Array(Tag),
  projects: Tasks.Model.fields.projects.fields.projects,
  picker: Tasks.Model.fields.picker,
  tagPickerError: Tasks.Model.fields.tagPickerError,
  inlineImageUploads: markdownEditor.properties.inlineImageUploads,
  titleEdited: Schema.Boolean,
  writing: Schema.Boolean,
  hasIndex: Schema.Boolean,
};

const Screen = UiSchema.TaggedEnum({
  Create: {
    ...DocumentInputs,
    draft: Schema.NullOr(Draft),
    locked: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    saved: Schema.Boolean,
    uploading: Schema.Boolean,
    submitting: Schema.Boolean,
    cancelDisabled: Schema.Boolean,
    destinationBusy: Schema.Boolean,
    submitDisabled: Schema.Boolean,
  },
  Detail: {
    ...DocumentInputs,
    confirmed: Schema.NullOr(ConfirmedDescription),
    author: Schema.NullOr(Schema.String),
    dependencySlot: Schema.String,
    run: Schema.NullOr(TaskRun),
    runTime: Schema.Number,
  },
  ConfirmDelete: { config: alertDialogConfig },
  Delete: { open: Schema.Boolean, disabled: Schema.Boolean },
  Feedback: {
    saving: Schema.Boolean,
    errors: Schema.Array(
      Schema.Struct({
        id: Task.fields.id,
        message: Schema.String,
        retry: Schema.NullOr(Schema.String),
        discard: Schema.NullOr(Schema.String),
      }),
    ),
    error: Schema.NullOr(Schema.String),
    retryLoad: Schema.Boolean,
  },
  ReadOnly: { id: Task.fields.id, description: Schema.String },
});

const Event = UiSchema.TaggedEnum({
  Task: { message: Tasks.Message },
  PickedWorkspace: { id: Schema.String },
  ReviewedDestination: {},
});
const Interaction = UiSchema.TaggedEnum({ Interacted: { action: Event } });
type Event = typeof Event.Type;
type H = Html.H<Event>;
const emit = (message: Tasks.Message) => Event.Task({ message });
const editor = Html.customElement(markdownEditor);
const commitTitle = (id: string) =>
  emit(Tasks.Message.BlurredText({ id, field: "title" }));

const taskTitle = (
  screen: typeof Screen.cases.Create.Type | typeof Screen.cases.Detail.Type,
  h: H,
) => {
  const { task, titleEdited } = screen;
  const creating = screen._tag === "Create";
  const invalid = titleEdited && !task.title.trim();
  const errorId = creating ? "task-create-title-error" : "task-title-error";
  const input = h.span
    .class("task-document-input")
    .attr("data-value", task.title)
    .children(
      h.textarea
        .attrs({
          rows: "1",
          "aria-label": "Task title",
          maxlength: String(taskTitleLimit),
          placeholder: creating ? "New task" : "Task title",
          readonly: creating && screen.locked ? "" : undefined,
          id: creating ? Tasks.creationTitleId : undefined,
          autofocus: creating ? "" : undefined,
          "aria-required": creating ? "true" : undefined,
          "aria-invalid": invalid ? "true" : undefined,
          "aria-describedby": invalid ? errorId : undefined,
        })
        .value(task.title)
        .on("input", ({ value }) =>
          emit(
            Tasks.Message.EditedText({
              id: task.id,
              field: "title",
              value: value.replace(/[\r\n]+/gu, " "),
            }),
          ),
        )
        .on("blur", () => (creating ? undefined : commitTitle(task.id)))
        .on(
          "keydown",
          ({ key }) => (key === "Enter" ? commitTitle(task.id) : undefined),
          {
            preventDefault: true,
          },
        ),
    );
  return h.div
    .class("task-document-title")
    .children(
      (creating ? h.div : h.h1)
        .class("task-document-title-text")
        .children(input),
      invalid &&
        h.p
          .class("task-title-error")
          .attrs({ id: errorId, role: "status" })
          .children("Enter a task title."),
    );
};

const renderedDescription = (
  id: string,
  description: string,
  confirmed: typeof ConfirmedDescription.Type | null,
  h: H,
) =>
  description.trim() &&
  h.div
    .key(
      JSON.stringify([
        id,
        description,
        confirmed?.accountId,
        confirmed?.source?.workspaceId,
        confirmed?.source?.accessRevision,
        confirmed?.description,
      ]),
    )
    .class(
      `task-description-body task-description-rendered ${documentTypography.body}`,
    )
    .onMount(
      Mount.map(
        RenderTaskDescription({ taskId: id, description, confirmed }),
        emit,
      ),
    );

const description = (
  screen: typeof Screen.cases.Create.Type | typeof Screen.cases.Detail.Type,
  h: H,
) => {
  const { task, source } = screen;
  const creating = screen._tag === "Create";
  if (!creating && task.status !== defaultTaskStatus)
    return renderedDescription(task.id, task.description, screen.confirmed, h);
  return editor(h)
    .key(
      source
        ? `${source.workspaceId}:${source.accessRevision}:${task.id}`
        : task.id,
    )
    .value(task.description)
    .readOnly(creating && screen.locked)
    .imageCollection(taskAttachmentsApi(task.id))
    .imageSource(source ?? null)
    .label("Description")
    .placeholder("Add a description…")
    .limit(taskDescriptionLimit)
    .revision(task.revision ?? null)
    .inlineImageUploads(screen.inlineImageUploads)
    .on("description-image-pasted", (image) => {
      const picked = Attachments.Message.Picked({ taskId: task.id, ...image });
      return emit(
        creating
          ? Tasks.toDraftScreenshotMessage(picked)
          : Tasks.toAttachmentsMessage(picked),
      );
    })
    .on("description-edited", (value) =>
      emit(
        Tasks.Message.EditedText({ id: task.id, field: "description", value }),
      ),
    )
    .on("description-blurred", () =>
      creating
        ? undefined
        : emit(
            Tasks.Message.BlurredText({ id: task.id, field: "description" }),
          ),
    );
};

const destination = (
  { draft, destinationBusy: busy }: typeof Screen.cases.Create.Type,
  h: H,
) => {
  if (!draft) return undefined;
  const workspace = selectedWorkspace(draft);
  const options = draft.workspaces ?? [];
  const choose =
    !draft.parent && !draft.projectId && !draft.locked && options.length > 1;
  const shared = workspace && workspace.audience !== privateAudience;
  const error =
    draft.error && draft.error !== creationProblems.choose ? draft.error : null;
  if (
    !draft.loading &&
    !choose &&
    !shared &&
    !draft.parent &&
    !draft.notice &&
    !error &&
    !draft.locked
  )
    return undefined;
  return h.div.class("creation-destination").children(
    draft.loading
      ? h.p.attr("role", "status").children("Loading workspaces…")
      : choose &&
          nativeSelect(h, {
            label: "Workspace",
            value: workspace?.id ?? "",
            disabled: busy,
            options: [
              ...(!workspace
                ? [{ value: "", label: "Choose a workspace" }]
                : []),
              ...options.map((option) => {
                const name = workspaceSourceLabel(option, options);
                return {
                  value: option.id,
                  label:
                    option.audience === privateAudience
                      ? name
                      : `${name} · Shared`,
                };
              }),
            ],
            onChange: (id) => Event.PickedWorkspace({ id }),
          }),
    shared &&
      h.p
        .class("creation-audience")
        .attr("role", "status")
        .children(
          `${workspace.name} is shared. Check who has access before saving.`,
        ),
    draft.parent && h.p.children("This task will be linked as a prerequisite."),
    draft.notice && h.p.attr("role", "status").children(draft.notice),
    error && h.p.attr("role", "alert").children(error),
    (draft.locked || error) &&
      !draft.loading &&
      !busy &&
      button(h, {
        size: "sm",
        variant: "outline",
        onPress: Event.ReviewedDestination(),
      }).children("Review destination"),
  );
};

const documentHeader = (
  screen: typeof Screen.cases.Create.Type | typeof Screen.cases.Detail.Type,
  h: H,
) => {
  const creating = screen._tag === "Create";
  const properties = {
    ...screen,
    surface: creating ? ("creation" as const) : ("detail" as const),
    draft: creating ? screen.draft : null,
    locked: creating && screen.locked,
  };
  return h.div
    .class("task-document-header")
    .children(
      taskTitle(screen, h),
      h.div
        .class("task-property-strip")
        .children(
          taskProperty("tagIds", properties, h, emit),
          taskProperty("status", properties, h, emit),
          !screen.hiddenTaskFields.priority &&
            taskProperty("priority", properties, h, emit),
          taskProperty("assignee", properties, h, emit),
          taskProperty("projectId", properties, h, emit),
          !screen.hiddenTaskFields.dueOn &&
            taskProperty("dueOn", properties, h, emit),
          !creating &&
            h.div
              .class("task-dependency-slot")
              .onMount(PlaceLayerContent({ id: screen.dependencySlot })),
        ),
      creating && destination(screen, h),
    );
};

const createForm = (screen: typeof Screen.cases.Create.Type, h: H) => {
  const { saved, uploading, submitting, submitDisabled, cancelDisabled } =
    screen;
  return h.form
    .class("task-create-form")
    .on(
      "submit",
      () =>
        submitDisabled
          ? undefined
          : emit(
              saved
                ? Tasks.Message.RetriedDraftScreenshots()
                : Tasks.Message.Created(),
            ),
      { preventDefault: "always" },
    )
    .children(
      h.div.class("task-editor task-create-body").children(
        documentHeader(screen, h),
        description(screen, h),
        alert(
          {
            message: screen.error,
            severity: "error",
            announcement: "status",
          },
          h,
        ),
      ),
      h.div
        .class(`task-create-footer ${dialogFooterClassName}`)
        .attr("data-slot", "dialog-footer")
        .children(
          button(h, {
            variant: "outline",
            size: "sm",
            props: { disabled: cancelDisabled },
            onPress: emit(
              saved
                ? Tasks.Message.FinishedDraftScreenshots()
                : Tasks.Message.ClosedCreate(),
            ),
          }).children(saved ? "Finish without remaining files" : "Cancel"),
          button(h, {
            size: "sm",
            props: {
              type: "submit",
              disabled: submitDisabled,
              focusableWhenDisabled: submitting || uploading,
            },
          })
            .attrs({
              id: Tasks.creationSubmitId,
              "aria-busy": submitting || uploading ? "true" : undefined,
            })
            .children(
              (submitting || uploading) && spinnerIcon(h, 14),
              saved
                ? uploading
                  ? "Uploading…"
                  : "Retry image uploads"
                : submitting
                  ? "Adding…"
                  : "Add task",
            ),
        ),
    );
};

const mailSources = (description: string, h: H) => {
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
  return (
    sources.size > 0 &&
    h.ul
      .class("task-mail-sources")
      .attr("aria-label", "Mail sources")
      .children(
        [...sources].map(([href, label]) =>
          h.li.key(href).children(h.a.attr("href", href).children(label)),
        ),
      )
  );
};

const detail = (screen: typeof Screen.cases.Detail.Type, h: H) =>
  h.div
    .class("task-editor")
    .children(
      documentHeader(screen, h),
      description(screen, h),
      screen.author && h.p.children(`Created by ${screen.author}`),
      mailSources(screen.task.description, h),
      screen.run && latestRunDetails(screen.run, screen.runTime, h),
    );

const confirmDelete = (config: typeof alertDialogConfig.Type, h: H) =>
  AlertDialog(h, {
    props: { config },
    onEmit: {
      Confirmed: () => emit(Tasks.Message.ConfirmedDelete()),
      Dismissed: () => emit(Tasks.Message.DismissedDeleteDialog()),
      Closed: () => emit(Tasks.Message.ClosedDeleteDialog()),
    },
  });

const deleteAction = (
  { open, disabled }: typeof Screen.cases.Delete.Type,
  h: H,
) =>
  button(h, {
    variant: "ghost",
    size: "icon-sm",
    props: { disabled },
    onPress: emit(Tasks.Message.RequestedDelete()),
  })
    .attrs({
      id: Tasks.deleteTaskButtonId,
      title: "Delete task",
      "aria-label": "Delete task",
      "aria-haspopup": "dialog",
      "aria-controls": Tasks.deleteDialogId,
      "aria-expanded": open ? "true" : "false",
    })
    .children(outlineIcon(h, trashIconPaths));

const feedback = (screen: typeof Screen.cases.Feedback.Type, h: H) =>
  h.div.children(
    h.div
      .class("task-save-state")
      .attr("role", "status")
      .children(screen.saving ? "Saving…" : ""),
    screen.errors.map(({ id, message, retry, discard }) =>
      h.div.key(id).children(
        alert(
          {
            message,
            severity: "error",
            announcement: "status",
            action: h.div.class("task-edit-recovery").children(
              retry &&
                button(h, {
                  variant: "outline",
                  size: "sm",
                  onPress: emit(Tasks.Message.RetriedEdit({ id })),
                }).children(retry),
              discard &&
                button(h, {
                  variant: "ghost",
                  size: "sm",
                  onPress: emit(Tasks.Message.DiscardedEdit({ id })),
                }).children(discard),
            ),
          },
          h,
        ),
      ),
    ),
    alert(
      {
        message: screen.error,
        severity: "error",
        announcement: "status",
        action: screen.retryLoad
          ? button(h, {
              variant: "outline",
              size: "sm",
              onPress: emit(Tasks.Message.Retried()),
            }).children("Retry")
          : undefined,
      },
      h,
    ),
  );

const element = CustomElement.define({
  tag: "orumai-task-editor",
  properties: { screen: Schema.NullOr(Screen) },
  events: { interacted: Interaction.cases.Interacted },
});
export const TaskEditor = Html.component({
  name: "TaskEditor",
  props: Schema.Struct(element.properties),
  model: Schema.Void,
  message: Event,
  events: Interaction,
}).make({
  init: () => undefined,
  update: {
    Task: ($, event) => $.emit(Interaction.Interacted({ action: event })),
    PickedWorkspace: ($, event) =>
      $.emit(Interaction.Interacted({ action: event })),
    ReviewedDestination: ($, event) =>
      $.emit(Interaction.Interacted({ action: event })),
  },
  view: (h) =>
    h.props.screen
      ? Screen.match(h.props.screen, {
          Create: (screen) => createForm(screen, h),
          Detail: (screen) => detail(screen, h),
          ConfirmDelete: ({ config }) => confirmDelete(config, h),
          Delete: (screen) => deleteAction(screen, h),
          Feedback: (screen) => feedback(screen, h),
          ReadOnly: ({ id, description }) =>
            renderedDescription(id, description, null, h) || h.div,
        })
      : h.div,
});

export const register = () => {
  if (customElements.get(element.tag)) return;
  BrowserHost.defineElement(element.tag, TaskEditor, {
    props: { screen: null },
  }).pipe(Layer.launch, Effect.runFork);
};

const hosted = <Parent>(
  key: string,
  screen: typeof Screen.Type,
  h: HtmlBuilder<Parent>,
  onEvent?: (event: Event) => Parent,
) => {
  const host = element.withMessage(h);
  return host([
    h.Key(key),
    host.Screen(screen),
    ...(onEvent ? [host.OnInteracted(({ action }) => onEvent(action))] : []),
  ]);
};

export type TaskDocumentInputs = ViewInputs & {
  hiddenTaskFields: typeof DocumentInputs.hiddenTaskFields.Type;
};

const documentInputs = (model: Tasks.Model, inputs: TaskDocumentInputs) => ({
  ...inputs,
  source: model.source,
  sharedDestination:
    !!inputs.sharedDestination || model.source?.initial === false,
  projects: model.projects.projects,
  picker: model.picker,
  tagPickerError: model.tagPickerError,
  writing: model.request !== null,
  hasIndex: model.index !== null,
});

export const creationScreen = (
  model: Tasks.Model,
  {
    blocked,
    scopedDraft,
    destinationBusy,
    ...inputs
  }: TaskDocumentInputs & {
    blocked: boolean;
    scopedDraft: Draft | null;
    destinationBusy?: boolean;
  },
) => {
  const creation = model.creation;
  if (!creation) return null;
  const { draft, saved, upload, validatingScreenshots } = creation;
  const submitting = model.request?.operation._tag === "Create";
  return Screen.Create({
    ...documentInputs(model, inputs),
    task: draft,
    draft: scopedDraft,
    tags: scopedDraft
      ? (selectedWorkspace(scopedDraft)?.tags ?? [])
      : sortedTags(model),
    inlineImageUploads: creation.inlineImageUploads,
    locked: Tasks.creationFieldsLocked(model),
    titleEdited: creation.titleEdited,
    error: saved
      ? upload
        ? null
        : (creation.screenshots.find(({ error }) => error)?.error ??
          "Task created. Retry the image uploads or finish without the remaining images.")
      : creation.error !== scopedDraft?.error
        ? creation.error
        : null,
    saved: !!saved,
    uploading: upload !== null,
    submitting,
    cancelDisabled: Tasks.writingCreation(model),
    destinationBusy: destinationBusy ?? Tasks.writingCreation(model),
    submitDisabled:
      blocked ||
      (saved
        ? upload !== null
        : model.request !== null ||
          !draft.title.trim() ||
          draft.description.length > taskDescriptionLimit ||
          validatingScreenshots > 0),
  });
};

export const createView = <Parent>(
  model: Tasks.Model,
  inputs: Parameters<typeof creationScreen>[1],
  h: HtmlBuilder<Parent>,
  actions: {
    task: (message: Tasks.Message) => Parent;
    workspace: (id: string) => Parent;
    reviewDestination: () => Parent;
  },
) => {
  const screen = creationScreen(model, inputs);
  return screen
    ? hosted(screen.task.id, screen, h, (event) => {
        switch (event._tag) {
          case "Task":
            return actions.task(event.message);
          case "PickedWorkspace":
            return actions.workspace(event.id);
          case "ReviewedDestination":
            return actions.reviewDestination();
        }
      })
    : h.empty;
};

export const deleteTaskDialog = (
  model: Tasks.Model,
  h: HtmlBuilder<Tasks.Message>,
) => {
  const { deletion } = model;
  const pending =
    model.request?.operation._tag === "Delete" || deletion?.completed === true;
  const task = Tasks.selectedTask(model);
  const changed = !!deletion && task?.revision !== deletion.revision;
  return hosted(
    "task-confirm-delete",
    Screen.ConfirmDelete({
      config: {
        id: Tasks.deleteDialogId,
        triggerId: Tasks.deleteTaskButtonId,
        open: model.deleteDialogOpen,
        title: "Delete task?",
        description: `“${deletion?.title ?? ""}” and its screenshots will be permanently deleted.`,
        confirmLabel: "Delete task",
        pendingLabel: "Deleting…",
        pending,
        disabled: changed || (!!deletion && saving(model.edits[deletion.id])),
        error: deletion?.completed
          ? null
          : (deletion?.error ??
            (changed
              ? task
                ? Tasks.deleteConflictMessage
                : "This task has been deleted."
              : null)),
      },
    }),
    h,
    taskEvent,
  );
};

const taskEvent = (event: Event) =>
  event._tag === "Task" ? event.message : Tasks.Message.FocusUpdated();

export const detailDocument = (
  model: Tasks.Model,
  saved: Task,
  inputs: TaskDocumentInputs,
  dependencySlot: string,
  h: HtmlBuilder<Tasks.Message>,
) => {
  const task = Tasks.editedTask(model, saved);
  const edit = model.edits[task.id];
  return hosted(
    task.id,
    Screen.Detail({
      ...documentInputs(model, inputs),
      task: {
        ...task,
        title: edit?.text.title?.value ?? task.title,
        description: edit?.text.description?.value ?? task.description,
      },
      tags: sortedTags(model),
      inlineImageUploads: model.attachments.inlineImageUploads,
      titleEdited: !!edit?.text.title,
      confirmed:
        model.accountId && model.index
          ? {
              accountId: model.accountId,
              ...(model.source ? { source: model.source } : {}),
              description: saved.description,
              version:
                model.writeVersions.tasks[task.id] ?? model.index.version,
            }
          : null,
      author:
        model.source?.initial === false && task.author
          ? (task.authorName ??
            (task.author === "owner"
              ? "the workspace owner"
              : "a workspace member"))
          : null,
      dependencySlot,
      run: Tasks.taskRunActivity(model, task) ?? null,
      runTime: model.runActivityTime,
    }),
    h,
    taskEvent,
  );
};

export const taskDeleteAction = (
  model: Tasks.Model,
  h: HtmlBuilder<Tasks.Message>,
) =>
  model.selectedId
    ? hosted(
        Tasks.deleteDialogId,
        Screen.Delete({
          open: model.deleteDialogOpen,
          disabled: !Tasks.selectedTask(model) || model.request !== null,
        }),
        h,
        taskEvent,
      )
    : h.empty;

export const taskEditStatus = (
  model: Tasks.Model,
  h: HtmlBuilder<Tasks.Message>,
  { showLoadError = false, retryLoad = false } = {},
) =>
  hosted(
    "task-edit-status",
    Screen.Feedback({
      saving: Object.values(model.edits).some(saving),
      errors: Object.entries(model.edits).flatMap(([id, draft]) => {
        if (!draft.error) return [];
        const task = model.index?.tasks.find((task) => task.id === id);
        const conflict = draft.error === "conflict";
        const name =
          model.selectedId !== id ? ` for “${task?.title ?? "a task"}”` : "";
        return [
          {
            id,
            message: !task
              ? "The task is no longer available. Your draft is still in this session."
              : conflict
                ? `The saved task changed${name}. Apply your edits to the latest version or use the saved values.`
                : `Could not save changes${name}.`,
            retry: task ? (conflict ? "Apply my edits" : "Retry save") : null,
            discard: !task
              ? "Discard draft"
              : conflict
                ? "Use saved values"
                : null,
          },
        ];
      }),
      error: showLoadError ? (model.error?.message ?? null) : null,
      retryLoad: retryLoad && !!model.error && !model.index,
    }),
    h,
    taskEvent,
  );

export const readOnlyTaskDescription = <Parent>(
  id: string,
  description: string,
  h: HtmlBuilder<Parent>,
) => hosted(id, Screen.ReadOnly({ id, description }), h);
