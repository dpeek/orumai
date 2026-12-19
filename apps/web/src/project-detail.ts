import { chatIconPaths, Dialog, editIconPaths } from "@orumai/ui";
import {
  alert,
  button,
  buttonClassName,
  detailHeader,
  detailProperties,
  detailSection,
  dialogFooterClassName,
  field,
  inputClassName,
  item,
  itemGroup,
  outlineIcon,
  textareaClassName,
  timestamp,
} from "@orumai/ui/effect";
import { Effect, Layer, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { BrowserHost, Html } from "effect/ui/html";
import { CustomElement } from "foldkit";
import type { Html as FoldkitHtml, HtmlBuilder } from "foldkit/html";
import { itemDetail, type ItemDetailInputs } from "./item-detail.ts";
import { runActivity } from "./task-run-view.ts";
import { TaskRun } from "./task-run-contract.ts";
import {
  baseBranchLimit,
  Project,
  projectDescriptionLimit,
  repositoryUrlLimit,
} from "./task-projects-contract.ts";
import * as Projects from "./task-projects.ts";
import { taskProjectPath, taskTitleLimit } from "./tasks-contract.ts";
import {
  type Message,
  type Model,
  recentProjectRuns,
  toProjectMessage,
} from "./tasks.ts";

const Screen = UiSchema.TaggedEnum({
  Detail: {
    project: Project,
    chat: Schema.NullOr(Schema.String),
    repository: Schema.NullOr(Schema.String),
    dialogId: Schema.String,
  },
  Runs: {
    rows: Schema.Array(
      Schema.Struct({
        title: Schema.String,
        href: Schema.String,
        run: TaskRun,
      }),
    ),
    activityTime: Schema.Number,
    now: Schema.Number,
  },
  Form: {
    form: Projects.Form,
    pending: Schema.Boolean,
    configureRepository: Schema.Boolean,
  },
});
const Event = UiSchema.TaggedEnum({
  Project: { message: Projects.Message },
});
type Event = typeof Event.Type;
type H = Html.H<Event>;
const dispatch = (message: Projects.Message) => Event.Project({ message });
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

const formView = (
  { form, pending, configureRepository }: typeof Screen.cases.Form.Type,
  h: H,
) =>
  h.form
    .class("task-project-form")
    .on(
      "submit",
      () => (pending ? undefined : dispatch(Projects.Message.Submitted())),
      { preventDefault: "always" },
    )
    .children(
      fields
        .filter(
          ({ key }) =>
            configureRepository || key === "name" || key === "description",
        )
        .map(({ key, label, limit }) => {
          const id = `task-project-${key}`;
          const error = form.errors[key];
          const attrs = {
            id,
            maxlength: String(limit),
            readonly: pending ? "" : undefined,
            "aria-invalid": error !== null ? ("true" as const) : undefined,
            "aria-describedby": error ? `${id}-error` : undefined,
          };
          const change = ({ value }: { value: string }) =>
            dispatch(Projects.Message.ChangedField({ field: key, value }));
          return h.div.key(key).children(
            field(
              h,
              label,
              key === "description"
                ? h.textarea
                    .class(textareaClassName)
                    .attrs({ ...attrs, "data-slot": "textarea", rows: "3" })
                    .value(form.fields[key])
                    .on("input", change)
                : h.input
                    .class(inputClassName)
                    .attrs({
                      ...attrs,
                      "data-slot": "input",
                      type: "text",
                      autofocus: key === "name" ? "" : undefined,
                    })
                    .value(form.fields[key])
                    .on("input", change),
            ),
            error &&
              h.p
                .class("task-project-field-error")
                .attrs({ id: `${id}-error`, role: "alert" })
                .children(error),
          );
        }),
      alert(
        { message: form.error, severity: "error", announcement: "status" },
        h,
      ),
      h.div
        .class(dialogFooterClassName)
        .attr("data-slot", "dialog-footer")
        .children(
          button(h, {
            variant: "ghost",
            props: { disabled: pending },
            onPress: dispatch(
              Projects.Message.GotDialog({
                message: Dialog.Message.RequestedClose(),
              }),
            ),
          }).children("Cancel"),
          button(h, {
            props: {
              type: "submit",
              disabled: pending,
              focusableWhenDisabled: pending,
            },
          }).children(pending ? "Saving…" : "Save"),
        ),
    );

const detail = (
  { project, chat, repository, dialogId }: typeof Screen.cases.Detail.Type,
  h: H,
) =>
  h.div.class("project-overview").children(
    detailHeader(
      project.name,
      [
        chat &&
          h.a
            .class(buttonClassName({ variant: "outline", size: "sm" }))
            .attrs({ href: chat, "data-slot": "button" })
            .children(outlineIcon(h, chatIconPaths), "Project chat"),
        button(h, {
          variant: "ghost",
          size: "sm",
          onPress: dispatch(Projects.Message.OpenedEdit({ id: project.id })),
        })
          .attrs({ "aria-haspopup": "dialog", "aria-controls": dialogId })
          .children(outlineIcon(h, editIconPaths), "Edit project"),
      ],
      h,
    ),
    project.description &&
      h.p.class("project-description").children(project.description),
    project.repositoryUrl &&
      detailProperties(
        [
          {
            label: "Repository",
            value: repository
              ? h.a
                  .attrs({
                    href: repository,
                    target: "_blank",
                    rel: "noreferrer",
                  })
                  .children(repository)
              : project.repositoryUrl,
          },
          { label: "Base branch", value: h.code.children(project.baseBranch) },
        ],
        h,
      ),
  );

const recentRuns = (
  { rows, activityTime, now }: typeof Screen.cases.Runs.Type,
  h: H,
) =>
  detailSection(
    {
      title: "Recent task runs",
      content: itemGroup(
        rows.map(({ title, href, run }) =>
          item(
            {
              key: run.id,
              title,
              href,
              description: runActivity(run, activityTime, h),
              action: timestamp(run.updatedAt, now, h),
            },
            h,
          ),
        ),
        h,
      ),
    },
    h,
  );

const element = CustomElement.define({
  tag: "orumai-project-detail",
  properties: { screen: Schema.NullOr(Screen) },
  events: { project: Event.cases.Project },
});
export const ProjectDetail = Html.component({
  name: "ProjectDetail",
  props: Schema.Struct(element.properties),
  model: Schema.Void,
  message: Event,
  events: Event,
}).make({
  init: () => undefined,
  update: { Project: ($, event) => $.emit(event) },
  view: (h) =>
    h.props.screen
      ? Screen.match(h.props.screen, {
          Detail: (screen) => detail(screen, h),
          Form: (screen) => formView(screen, h),
          Runs: (screen) => recentRuns(screen, h),
        })
      : h.div,
});

export const register = () => {
  if (customElements.get(element.tag)) return;
  BrowserHost.defineElement(element.tag, ProjectDetail, {
    props: { screen: null },
  }).pipe(Layer.launch, Effect.runFork);
};

const hosted = <Parent>(
  key: string,
  screen: typeof Screen.Type,
  h: HtmlBuilder<Parent>,
  emit: (message: Projects.Message) => Parent,
) => {
  const host = element.withMessage(h);
  return host([
    h.Key(key),
    host.Screen(screen),
    host.OnProject(({ message }) => emit(message)),
  ]);
};

export const projectFormScreen = (
  model: Projects.Model,
  configureRepository: boolean,
) =>
  model.form
    ? Screen.Form({
        form: model.form,
        pending: model.save !== null,
        configureRepository,
      })
    : null;

export const projectForm = <Parent>(
  model: Projects.Model,
  configureRepository: boolean,
  h: HtmlBuilder<Parent>,
  emit: (message: Projects.Message) => Parent,
) => {
  const screen = projectFormScreen(model, configureRepository);
  return screen ? hosted(screen.form.id, screen, h, emit) : h.empty;
};

export const projectScreen = (model: Model, project: Project) => {
  const { chat, repository } = Projects.projectLinks(
    project,
    model.source?.initial === false ? null : model.accountId,
  );
  return Screen.Detail({
    project,
    chat,
    repository,
    dialogId: model.projects.dialog.id,
  });
};

const projectRuns = (
  model: Model,
  id: string,
  href?: (id: string) => string,
) => {
  const runs = recentProjectRuns({ ...model, projectId: id });
  return runs.length
    ? Screen.Runs({
        rows: runs.map(({ task, run }) => ({
          title: task.title,
          href: href?.(task.id) ?? taskProjectPath(id, task.id),
          run,
        })),
        activityTime: model.runActivityTime,
        now: Date.now(),
      })
    : null;
};

export const projectDetail = (
  model: Model,
  project: Project,
  {
    related,
    tasks,
    href,
    pane,
  }: ItemDetailInputs & {
    tasks?: FoldkitHtml;
    href?: (id: string) => string;
    pane?: { header: FoldkitHtml; dialog: FoldkitHtml };
  },
  h: HtmlBuilder<Message>,
) => {
  const { id } = project;
  const runs = projectRuns(model, id, href);
  const detail = itemDetail(
    {
      id,
      kind: "project",
      ...(pane ?? { embedded: true }),
      body: {
        sections: [
          hosted(id, projectScreen(model, project), h, toProjectMessage),
          ...(tasks ? [tasks] : []),
          ...(runs ? [hosted("project-runs", runs, h, toProjectMessage)] : []),
        ],
        related,
        collections: ["file"],
      },
    },
    h,
  );
  return pane
    ? detail
    : h.div(
        [
          h.Key(id),
          h.Class(
            tasks
              ? "project-scroll workspace-results"
              : "project-scroll project-pane",
          ),
          h.Role("group"),
          h.AriaLabel("Scrollable project details"),
          h.Tabindex(0),
        ],
        [detail],
      );
};
