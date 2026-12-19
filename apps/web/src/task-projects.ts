import { checkReplicaAccess } from "./browser-replica-caches.ts";
import { readSessionChange } from "./browser-session-change.ts";
import { ItemSource, editorHeaders } from "./item-sync-contract.ts";
import { replicaScope, scopeRevoked } from "./replica-scope.ts";
import { Dialog, ItemActionMenu } from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import * as Command from "./route-command.ts";
import * as Update from "./route-update.ts";
import { UiSchema as MessageSchema } from "effect/ui";
import { instanceOwnerId } from "./auth-contract.ts";
import { chatConversationPath } from "./chat-route.ts";
import { runnerRepositoryName } from "./project-chat-contract.ts";
import { refreshItems } from "./item-replica.ts";
import { projectsFromItems } from "./item-projects.ts";
import {
  type ItemIndex,
  itemVersionOf,
  itemsFallbackHeader,
} from "./item-sync-contract.ts";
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
export const Form = Schema.Struct({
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
  // The list, fallback reads and individual edits share the item cursor.
  itemVersion: Schema.NullOr(Schema.Natural),
  unversioned: Schema.Boolean,
  load: Schema.NullOr(ItemId),
  loadError: Schema.Boolean,
  save: Schema.NullOr(
    Schema.Struct({
      request: ItemId,
      startedAt: Schema.NullOr(Schema.Natural),
    }),
  ),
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
  itemVersion: null,
  unversioned: false,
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

export const Message = MessageSchema.TaggedEnum({
  Load: { refresh: Schema.Boolean },
  Synced: { version: Schema.Natural, projects: Projects },
  Loaded: {
    request: ItemId,
    projects: Schema.NullOr(Projects),
    itemVersion: Schema.NullOr(Schema.Natural),
  },
  OpenedCreate: {},
  OpenedEdit: { id: ItemId },
  ChangedField: { field: Field, value: Schema.String },
  Submitted: {},
  Saved: {
    request: ItemId,
    project: Schema.NullOr(Project),
    itemVersion: Schema.NullOr(Schema.Natural),
  },
  SessionExpired: { request: ItemId },
  GotDialog: { message: Dialog.Message },
  GotMenu: { surface: Surface, message: ItemActionMenu.Message },
});
export type Message = typeof Message.Type;

export const projectSource = (
  index: ItemIndex | null,
  failed: boolean,
  selectedId: string | null,
): Message | null => {
  if (!index && !failed) return null;
  const projects = projectsFromItems(index);
  // A bookmarked project can be newer than the last confirmed sidebar.
  // Check the server before redirecting away from a missing project.
  if (
    !index ||
    failed ||
    !projects ||
    (selectedId && !projects.some(({ id }) => id === selectedId))
  )
    return Message.Load({ refresh: true });
  return Message.Synced({ version: index.version, projects });
};

export const loading = (model: Model) =>
  !!model.load || (model.projects === null && !model.loadError);
export const OutMessage = MessageSchema.TaggedEnum({
  Saved: {},
  SessionExpired: {},
});
type Result = Update.ReturnWithOutMessage<
  Model,
  Message,
  typeof OutMessage.Type
>;

const requestArgs = {
  accountId: Schema.String,
  request: ItemId,
  source: Schema.optionalKey(ItemSource),
  epoch: Schema.NullOr(Schema.String),
};
const checkAccess = ({
  epoch,
  accountId,
  source,
}: {
  epoch: string | null;
  accountId: string;
  source?: ItemSource | undefined;
}) => {
  if (
    epoch !== readSessionChange() ||
    (source && scopeRevoked(replicaScope(accountId, source)))
  )
    throw new Error("Workspace access changed");
};
const Load = Command.define("LoadTaskProjects", {
  args: requestArgs,
  messages: [Message.Loaded, Message.SessionExpired],
  execute: ({ accountId, request, source, epoch }) =>
    Effect.tryPromise(async (signal) => {
      checkAccess({ epoch, accountId, source });
      const response = await fetch(taskProjectsApi, {
        signal,
        cache: "no-store",
        headers: {
          [tasksAccountHeader]: accountId,
          ...editorHeaders(source),
          [itemsFallbackHeader]: "1",
        },
      });
      checkReplicaAccess(response, accountId, source);
      if (response.status === 401 || response.status === 403)
        return Message.SessionExpired({ request });
      checkAccess({ epoch, accountId, source });
      if (!response.ok) throw new Error("Project list request failed");
      return Message.Loaded({
        request,
        itemVersion: itemVersionOf(response),
        projects: Schema.decodeUnknownSync(Projects)(await response.json()),
      });
    }).pipe(
      Effect.orElseSucceed(() =>
        Message.Loaded({ request, projects: null, itemVersion: null }),
      ),
    ),
});
const Save = Command.define("SaveTaskProject", {
  args: { ...requestArgs, project: Project, editing: Schema.Boolean },
  messages: [Message.Saved, Message.SessionExpired],
  execute: ({ accountId, request, project, editing, source, epoch }) =>
    Effect.tryPromise(async (signal) => {
      checkAccess({ epoch, accountId, source });
      const response = await fetch(taskProjectsApi, {
        method: editing ? "PUT" : "POST",
        signal,
        headers: {
          [tasksAccountHeader]: accountId,
          ...editorHeaders(source),
          "content-type": "application/json",
          "x-effect-auth-csrf": "1",
        },
        body: JSON.stringify(project),
      });
      checkReplicaAccess(response, accountId, source);
      if (response.status === 401 || response.status === 403)
        return Message.SessionExpired({ request });
      if (!response.ok) throw new Error("Project save failed");
      checkAccess({ epoch, accountId, source });
      refreshItems(accountId, source);
      return Message.Saved({
        request,
        itemVersion: itemVersionOf(response),
        project: Schema.decodeUnknownSync(Project)(await response.json()),
      });
    }).pipe(
      Effect.orElseSucceed(() =>
        Message.Saved({ request, project: null, itemVersion: null }),
      ),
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

const sameProjects = Schema.toEquivalence(Projects);
const loadProjects = (
  model: Model,
  accountId: string,
  source?: ItemSource,
): Result => {
  if (model.load || model.save) return { model };
  const request = crypto.randomUUID();
  return {
    model: { ...model, load: request, loadError: false },
    commands: [
      Load({
        accountId,
        request,
        epoch: readSessionChange(),
        ...(source ? { source } : {}),
      }),
    ],
  };
};

export const update = (
  model: Model,
  message: Message,
  accountId: string,
  source?: ItemSource,
): Result =>
  Message.match(message, {
    Synced: ({ version, projects }) => {
      if (model.itemVersion !== null && model.itemVersion > version)
        return { model };
      // An old Worker can confirm a write without a cursor. A cached list
      // cannot supersede it until the values agree or a fresh read decides.
      if (
        model.unversioned &&
        model.projects &&
        !sameProjects(model.projects, projects)
      )
        return loadProjects(model, accountId, source);
      return {
        model: {
          ...model,
          projects,
          itemVersion: version,
          unversioned: false,
          load: null,
          loadError: false,
        },
      };
    },
    Load: ({ refresh }) =>
      model.projects && !refresh
        ? { model }
        : loadProjects(model, accountId, source),
    Loaded: ({ request, projects, itemVersion }) => {
      if (model.load !== request) return { model };
      const next = {
        ...model,
        load: null,
        loadError: !projects && !model.projects,
      };
      if (
        !projects ||
        (itemVersion !== null && itemVersion < (model.itemVersion ?? 0))
      )
        return { model: next };
      return {
        model: {
          ...next,
          projects,
          itemVersion: itemVersion ?? model.itemVersion,
          unversioned: itemVersion === null,
        },
      };
    },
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
      const noRepository =
        source?.initial === false &&
        (source.owner === false ||
          (!project.repositoryUrl && !project.baseBranch));
      for (const field of Field.literals) {
        if (
          noRepository &&
          (field === "repositoryUrl" || field === "baseBranch")
        )
          continue;
        if (!Schema.is(ProjectFields.fields[field])(project[field]))
          errors[field] = fieldErrors[field];
      }
      if (Object.values(errors).some(Boolean))
        return { model: { ...model, form: { ...form, errors } } };
      const request = crypto.randomUUID();
      return {
        model: {
          ...model,
          load: null,
          save: { request, startedAt: model.itemVersion },
        },
        commands: [
          Save({
            accountId,
            request,
            project,
            editing: form.editing,
            epoch: readSessionChange(),
            ...(source ? { source } : {}),
          }),
        ],
      };
    },
    Saved: ({ request, project, itemVersion }) => {
      const form = model.form;
      if (model.save?.request !== request || !model.projects) return { model };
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
      const stale =
        itemVersion === null
          ? model.save.startedAt !== model.itemVersion
          : itemVersion < (model.itemVersion ?? 0);
      const projects = stale
        ? model.projects
        : find(model, project.id)
          ? model.projects.map((item) =>
              item.id === project.id ? project : item,
            )
          : [...model.projects, project];
      const closed = foldDialog(
        {
          ...next,
          projects,
          itemVersion: stale
            ? model.itemVersion
            : (itemVersion ?? model.itemVersion),
          unversioned: stale ? model.unversioned : itemVersion === null,
        },
        Dialog.Message.RequestedClose(),
      );
      if (itemVersion !== null)
        return { ...closed, outMessage: OutMessage.Saved() };
      const checked = loadProjects(closed.model, accountId, source);
      return {
        ...checked,
        commands: [...(closed.commands ?? []), ...(checked.commands ?? [])],
        outMessage: OutMessage.Saved(),
      };
    },
    SessionExpired: ({ request }) =>
      request === model.load || request === model.save?.request
        ? { model, outMessage: OutMessage.SessionExpired() }
        : { model },
  });
