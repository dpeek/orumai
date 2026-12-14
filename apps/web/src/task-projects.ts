import { Dialog, ItemActionMenu } from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import { Command, Update } from "foldkit";
import { defineMessageUnion } from "foldkit/message";
import { instanceOwnerId } from "./auth-contract.ts";
import { chatConversationPath } from "./chat-contract.ts";
import { runnerRepositoryName } from "./project-chat-contract.ts";
import { refreshItems } from "./item-replica.ts";
import { ItemId } from "./items-contract.ts";
import {
  Project,
  projectDescriptionLimit,
  ProjectFields,
  Projects,
  taskProjectsApi,
} from "./task-projects-contract.ts";
import { tasksAccountHeader } from "./tasks-contract.ts";

export const projectLinks = (
  { id, repositoryUrl }: Project,
  accountId: string | null,
) => ({
  repository: /^https?:\/\//u.test(repositoryUrl) ? repositoryUrl : null,
  chat:
    accountId === instanceOwnerId && runnerRepositoryName(repositoryUrl)
      ? chatConversationPath(id)
      : null,
});

export const Surface = Schema.Literals(["sidebar", "sheet", "chat"]);
export type Surface = typeof Surface.Type;
const Field = Schema.Literals([
  "name",
  "description",
  "repositoryUrl",
  "baseBranch",
]);
export type Field = typeof Field.Type;
const Fields = Schema.Record(Field, Schema.String);
const Errors = Schema.Record(Field, Schema.NullOr(Schema.String));
const Form = Schema.Struct({
  id: ItemId,
  editing: Schema.Boolean,
  fields: Fields,
  errors: Errors,
  error: Schema.NullOr(Schema.String),
});
const noErrors: typeof Errors.Type = {
  name: null,
  description: null,
  repositoryUrl: null,
  baseBranch: null,
};
const fieldErrors = {
  name: "Enter a project name.",
  description: `Use ${projectDescriptionLimit.toLocaleString()} characters or fewer.`,
  repositoryUrl: "Enter a valid Git repository URL.",
  baseBranch: "Enter a valid Git branch name.",
};

export const menu = ItemActionMenu.create<"edit">();
export const Model = Schema.Struct({
  projects: Schema.NullOr(Projects),
  load: Schema.NullOr(ItemId),
  loadError: Schema.Boolean,
  save: Schema.NullOr(ItemId),
  menus: Schema.Struct({
    sidebar: ItemActionMenu.Model,
    sheet: ItemActionMenu.Model,
    chat: ItemActionMenu.Model,
  }),
  dialog: Dialog.Model,
  form: Schema.NullOr(Form),
});
export type Model = typeof Model.Type;
export const initial: Model = {
  projects: null,
  load: null,
  loadError: false,
  save: null,
  menus: {
    sidebar: ItemActionMenu.init("task-project-sidebar-actions"),
    sheet: ItemActionMenu.init("task-project-sheet-actions"),
    chat: ItemActionMenu.init("chat-project-actions"),
  },
  dialog: Dialog.init({ id: "task-project-dialog" }),
  form: null,
};
export const find = (model: Model, id: string | null) =>
  model.projects?.find((project) => project.id === id);

export const Message = defineMessageUnion({
  Load: { refresh: Schema.Boolean },
  Loaded: { request: ItemId, projects: Schema.NullOr(Projects) },
  OpenedCreate: {},
  OpenedEdit: { id: ItemId },
  ChangedField: { field: Field, value: Schema.String },
  Submitted: {},
  Saved: { request: ItemId, project: Schema.NullOr(Project) },
  SessionExpired: { request: ItemId },
  GotDialog: { message: Dialog.Message },
  GotMenu: { surface: Surface, message: ItemActionMenu.Message },
});
export type Message = typeof Message.Type;
export const OutMessage = defineMessageUnion({ Saved: {}, SessionExpired: {} });
type Result = Update.ReturnWithOutMessage<
  Model,
  Message,
  typeof OutMessage.Type
>;

const requestArgs = { accountId: Schema.String, request: ItemId };
const Load = Command.define("LoadTaskProjects", {
  args: requestArgs,
  messages: [Message.Loaded, Message.SessionExpired],
  execute: ({ accountId, request }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(taskProjectsApi, {
        signal,
        cache: "no-store",
        headers: { [tasksAccountHeader]: accountId },
      });
      if (response.status === 401 || response.status === 403)
        return Message.SessionExpired({ request });
      if (!response.ok) throw new Error("Project list request failed");
      return Message.Loaded({
        request,
        projects: Schema.decodeUnknownSync(Projects)(await response.json()),
      });
    }).pipe(
      Effect.orElseSucceed(() => Message.Loaded({ request, projects: null })),
    ),
});
const Save = Command.define("SaveTaskProject", {
  args: { ...requestArgs, project: Project, editing: Schema.Boolean },
  messages: [Message.Saved, Message.SessionExpired],
  execute: ({ accountId, request, project, editing }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(taskProjectsApi, {
        method: editing ? "PUT" : "POST",
        signal,
        headers: {
          [tasksAccountHeader]: accountId,
          "content-type": "application/json",
          "x-effect-auth-csrf": "1",
        },
        body: JSON.stringify(project),
      });
      if (response.status === 401 || response.status === 403)
        return Message.SessionExpired({ request });
      if (!response.ok) throw new Error("Project save failed");
      refreshItems(accountId);
      return Message.Saved({
        request,
        project: Schema.decodeUnknownSync(Project)(await response.json()),
      });
    }).pipe(
      Effect.orElseSucceed(() => Message.Saved({ request, project: null })),
    ),
});

const foldDialog = Update.foldChild({
  update: Dialog.update,
  read: (model: Model) => Option.some(model.dialog),
  write: (model, dialog) => ({ ...model, dialog }),
  toParentMessage: (message) => Message.GotDialog({ message }),
  foldOutMessage: () => (model) => ({ model }),
});

const open = (model: Model, project?: Project): Result =>
  foldDialog(
    {
      ...model,
      form: {
        id: project?.id ?? crypto.randomUUID(),
        editing: project !== undefined,
        fields: {
          name: project?.name ?? "",
          description: project?.description ?? "",
          repositoryUrl: project?.repositoryUrl ?? "",
          baseBranch: project?.baseBranch ?? "main",
        },
        errors: noErrors,
        error: null,
      },
    },
    Dialog.Message.RequestedOpen(),
  );

const edit = (model: Model, id: string | null): Result => {
  const project = find(model, id);
  return project && !model.form ? open(model, project) : { model };
};

export const update = (
  model: Model,
  message: Message,
  accountId: string,
): Result =>
  Message.match(message, {
    Load: ({ refresh }) => {
      if (model.load || model.save || (model.projects && !refresh))
        return { model };
      const request = crypto.randomUUID();
      return {
        model: { ...model, load: request, loadError: false },
        commands: [Load({ accountId, request })],
      };
    },
    Loaded: ({ request, projects }) =>
      model.load === request
        ? {
            model: {
              ...model,
              projects: projects ?? model.projects,
              load: null,
              loadError: projects === null && model.projects === null,
            },
          }
        : { model },
    OpenedCreate: () =>
      model.projects && !model.form ? open(model) : { model },
    OpenedEdit: ({ id }) => edit(model, id),
    GotMenu: ({ surface, message }) => {
      const result = menu.update(model.menus[surface], message);
      const next = {
        ...model,
        menus: { ...model.menus, [surface]: result.model },
      };
      const opened = edit(next, result.outMessage?.key ?? null);
      return {
        ...opened,
        commands: [
          ...Command.mapMessages(result.commands ?? [], (message) =>
            Message.GotMenu({ surface, message }),
          ),
          ...(opened.commands ?? []),
        ],
      };
    },
    GotDialog: ({ message }) => {
      if (model.save && message._tag === "RequestedClose") return { model };
      const result = foldDialog(model, message);
      return message._tag === "CompletedCloseDialog" ||
        message._tag === "Unmounted"
        ? { ...result, model: { ...result.model, form: null } }
        : result;
    },
    ChangedField: ({ field, value }) => {
      const form = model.form;
      if (!form || model.save) return { model };
      return {
        model: {
          ...model,
          form: {
            ...form,
            fields: { ...form.fields, [field]: value },
            errors: { ...form.errors, [field]: null },
            error: null,
          },
        },
      };
    },
    Submitted: () => {
      const form = model.form;
      if (!form || model.save || !model.dialog.isOpen) return { model };
      const project: Project = {
        id: form.id,
        name: form.fields.name.trim(),
        description: form.fields.description.trim()
          ? form.fields.description
          : "",
        repositoryUrl: form.fields.repositoryUrl.trim(),
        baseBranch: form.fields.baseBranch.trim(),
      };
      const errors = { ...noErrors };
      for (const field of Field.literals) {
        if (!Schema.is(ProjectFields.fields[field])(project[field]))
          errors[field] = fieldErrors[field];
      }
      if (Object.values(errors).some(Boolean))
        return { model: { ...model, form: { ...form, errors } } };
      const request = crypto.randomUUID();
      return {
        model: { ...model, load: null, save: request },
        commands: [
          Save({ accountId, request, project, editing: form.editing }),
        ],
      };
    },
    Saved: ({ request, project }) => {
      const form = model.form;
      if (model.save !== request || !model.projects) return { model };
      const next = { ...model, save: null };
      if (!project)
        return {
          model: {
            ...next,
            form: form && {
              ...form,
              error: "Could not save the project. Try again.",
            },
          },
        };
      const projects = find(model, project.id)
        ? model.projects.map((item) =>
            item.id === project.id ? project : item,
          )
        : [...model.projects, project];
      return {
        ...foldDialog({ ...next, projects }, Dialog.Message.RequestedClose()),
        outMessage: OutMessage.Saved(),
      };
    },
    SessionExpired: ({ request }) =>
      request === model.load || request === model.save
        ? { model, outMessage: OutMessage.SessionExpired() }
        : { model },
  });
