import { attribute } from "@orumai/ui/view-attributes";
import { Html as BrowserHtml } from "effect/ui/html";
import type { View } from "effect/ui";
import { applyAttributes } from "@orumai/ui/view-attributes";
import {
  chatIconPaths,
  circleCheckIconPaths,
  Dialog,
  editIconPaths,
  alert,
  buttonElement as button,
  ToolbarAction,
  taskIconPaths,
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
} from "@orumai/ui";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  detailProvenance,
  itemDetail,
  itemDetailToolbar,
  itemTitle,
  type DetailChrome,
  type ItemDetailInputs,
} from "./item-detail.ts";
import { runActivity } from "./task-run-view.ts";
import { TaskRun } from "./task-run-contract.ts";
import {
  baseBranchLimit,
  Project,
  projectDescriptionLimit,
  repositoryUrlLimit,
} from "./task-projects-contract.ts";
import * as Projects from "./task-projects.ts";
import { decisionsHref } from "./decisions-route.ts";
import { taskProjectPath, taskTitleLimit } from "./tasks-contract.ts";
import {
  type Message,
  type Model,
  recentProjectRuns,
  toProjectMessage,
} from "./tasks.ts";

type RouteContent = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const Screen = UiSchema.TaggedEnum({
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
              h,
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

const overview = (
  project: Project,
  repository: string | null,
  h: HtmlBuilder<Message>,
) =>
  h.div.class("project-overview").children(
    itemTitle(project.name, h),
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

export const ProjectDetail = Html.component({
  name: "ProjectDetail",
  props: Schema.Struct({ screen: Schema.NullOr(Screen) }),
  model: Schema.Void,
  message: Event,
  events: Event,
}).make({
  init: () => undefined,
  update: { Project: ($, event) => $.emit(event) },
  view: (h) =>
    h.props.screen
      ? Screen.match(h.props.screen, {
          Form: (screen) => formView(screen, h),
          Runs: (screen) => recentRuns(screen, h),
        })
      : h.div,
});

const hosted = <Parent>(
  key: string,
  screen: typeof Screen.Type,
  h: HtmlBuilder<Parent>,
  emit: (message: Projects.Message) => Parent,
) => {
  return applyAttributes(h.div, [
    attribute("class", "project-view-host"),
  ]).children(
    ProjectDetail(h, {
      key: key,
      props: { screen: screen },
      onEmit: { Project: ({ message }) => emit(message) },
    }),
  );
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
  return screen ? hosted(screen.form.id, screen, h, emit) : null;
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
    navigation,
    workspaceLabel,
    viewTasksHref,
    dialog,
  }: ItemDetailInputs &
    DetailChrome & {
      tasks?: RouteContent;
      href?: (id: string) => string;
      viewTasksHref?: string;
      dialog?: RouteContent;
    },
  h: HtmlBuilder<Message>,
) => {
  const { id } = project;
  const runs = projectRuns(model, id, href);
  const { chat, repository } = Projects.projectLinks(
    project,
    model.source?.initial === false ? null : model.accountId,
  );
  const detail = itemDetail(
    {
      id,
      kind: "project",
      embedded: Boolean(tasks),
      toolbar: itemDetailToolbar(
        "project",
        {
          navigation: navigation?.(),
          secondary: [
            viewTasksHref &&
              ToolbarAction(
                {
                  key: "view-project-tasks",
                  label: "View project tasks",
                  iconPaths: taskIconPaths,
                  href: viewTasksHref,
                },
                h,
              ),
            chat &&
              ToolbarAction(
                {
                  key: "project-decisions",
                  label: "Decisions",
                  iconPaths: circleCheckIconPaths,
                  href: decisionsHref({
                    tab: "needs",
                    projectIds: [id],
                    id: null,
                  }),
                },
                h,
              ),
            chat &&
              ToolbarAction(
                {
                  key: "project-chat",
                  label: "Project chat",
                  iconPaths: chatIconPaths,
                  href: chat,
                },
                h,
              ),
            ToolbarAction(
              {
                key: "edit-project",
                label: "Edit project",
                iconPaths: editIconPaths,
                dialogId: model.projects.dialog.id,
                onPress: toProjectMessage(Projects.Message.OpenedEdit({ id })),
              },
              h,
            ),
          ],
        },
        h,
      ),
      dialog,
      body: {
        sections: [
          detailProvenance(workspaceLabel, h),
          overview(project, repository, h),
          ...(tasks ? [tasks] : []),
          ...(runs ? [hosted("project-runs", runs, h, toProjectMessage)] : []),
        ],
        related,
        collections: ["file"],
      },
    },
    h,
  );
  return tasks
    ? h.div
        .key(id)
        .class("project-scroll workspace-results")
        .attr("role", "group")
        .attr("aria-label", "Scrollable project details")
        .attr("tabindex", String(0))
        .children([detail])
    : detail;
};
