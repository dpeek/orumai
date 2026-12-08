import {
  alert,
  button,
  checkbox,
  Dialog,
  field,
  input,
  item,
  itemGroup,
  nativeSelect,
  spinner,
} from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import { Command, Navigation, Render, Submodel, Update } from "foldkit";
import { focus } from "foldkit/dom";
import type { HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import * as Mount from "foldkit/mount";
import {
  deleteAccountPath,
  disablePilotPath,
  PlatformUsers,
  usersPath,
} from "./account-invitation-contract.ts";
import { adminRequest } from "./admin-settings-client.ts";
import { instanceOwnerId } from "./auth-contract.ts";
import {
  MailboxAssignments,
  mailboxAssignmentsApiPath,
  MailboxGrant,
} from "./mail-settings-contract.ts";
import { profileAvatar } from "./people.ts";
import { settingsSectionPath, userSettingsPath } from "./settings-route.ts";
import {
  isWorkspaceSplit,
  readWorkspaceLayout,
  SaveWorkspaceSplitView,
  WatchWorkspaceWidth,
  WorkspaceLayout,
  workspaceLayoutMessages,
} from "./workspace.ts";

const splitViewKey = "orumai-users-split-view";
const listId = "platform-users";
const rowLinkId = (id: string) => `platform-user-${encodeURIComponent(id)}`;
const createFormId = "create-platform-user-form";

const AccountAction = Schema.Literals(["disable", "delete"]);

export const Model = Schema.Struct({
  users: Schema.NullOr(PlatformUsers),
  request: Schema.NullOr(Schema.String),
  action: Schema.NullOr(
    Schema.Struct({ id: Schema.String, kind: AccountAction }),
  ),
  deleteStatus: Schema.NullOr(Schema.String),
  selectedId: Schema.NullOr(Schema.String),
  layout: WorkspaceLayout,
  assignments: Schema.NullOr(MailboxAssignments),
  assignmentRequest: Schema.NullOr(Schema.String),
  assignmentError: Schema.NullOr(Schema.String),
  assignmentStatus: Schema.NullOr(Schema.String),
  mailboxToAdd: Schema.String,
  error: Schema.NullOr(Schema.String),
  loadError: Schema.NullOr(Schema.String),
  status: Schema.NullOr(Schema.String),
  dialog: Dialog.Model,
  createDialog: Dialog.Model,
  createRequest: Schema.NullOr(Schema.String),
  createError: Schema.NullOr(Schema.String),
  createStatus: Schema.NullOr(Schema.String),
});
type Model = typeof Model.Type;

export const initial: Model = {
  users: null,
  request: null,
  action: null,
  deleteStatus: null,
  selectedId: null,
  layout: { wide: false, split: false },
  assignments: null,
  assignmentRequest: null,
  assignmentError: null,
  assignmentStatus: null,
  mailboxToAdd: "",
  error: null,
  loadError: null,
  status: null,
  dialog: Dialog.init({ id: "manage-platform-account" }),
  createDialog: Dialog.init({ id: "create-platform-user" }),
  createRequest: null,
  createError: null,
  createStatus: null,
};

export const init = (): Model => ({
  ...initial,
  layout: readWorkspaceLayout(splitViewKey),
});

export const isListVisible = (model: Model) =>
  model.selectedId === null || isWorkspaceSplit(model.layout);
export const selectedUser = (model: Model) =>
  model.users?.find(({ id }) => id === model.selectedId);

export const Message = defineMessageUnion({
  Opened: { id: Schema.NullOr(Schema.String) },
  Requested: {},
  Left: {},
  ...workspaceLayoutMessages,
  ToggledSplitView: {},
  RetriedAssignments: {},
  ChoseMailbox: { id: Schema.String },
  AddedMailbox: {},
  EditedGrant: { grant: MailboxGrant },
  RevokedGrant: { mailboxId: MailboxGrant.fields.mailboxId },
  LoadedAssignments: {
    assignmentRequest: Schema.String,
    assignments: Schema.NullOr(MailboxAssignments),
    error: Schema.NullOr(Schema.String),
  },
  SavedGrant: {
    assignmentRequest: Schema.String,
    method: Schema.Literals(["POST", "PUT", "DELETE"]),
    grant: MailboxGrant,
    error: Schema.NullOr(Schema.String),
  },
  RequestedCreate: {},
  SubmittedCreate: {},
  GotCreateDialogMessage: { message: Dialog.Message },
  FinishedCreate: {
    createRequest: Schema.String,
    error: Schema.NullOr(Schema.String),
  },
  RequestedAction: { id: Schema.String, kind: AccountAction },
  ConfirmedAction: {},
  GotDialogMessage: { message: Dialog.Message },
  Loaded: {
    request: Schema.String,
    users: Schema.NullOr(PlatformUsers),
    error: Schema.NullOr(Schema.String),
  },
  Finished: {
    request: Schema.String,
    accountId: Schema.String,
    kind: AccountAction,
    error: Schema.NullOr(Schema.String),
  },
  Mounted: {},
  Focused: {},
});
type Message = typeof Message.Type;

const toDialogMessage = (message: typeof Dialog.Message.Type) =>
  Message.GotDialogMessage({ message });
const foldDialog = Update.foldChild({
  update: Dialog.update,
  read: (model: Model) => Option.some(model.dialog),
  write: (model, dialog) => ({ ...model, dialog }),
  toParentMessage: toDialogMessage,
  foldOutMessage: () => (model) => ({ model }),
});

const toCreateDialogMessage = (message: typeof Dialog.Message.Type) =>
  Message.GotCreateDialogMessage({ message });
const foldCreateDialog = Update.foldChild({
  update: Dialog.update,
  read: (model: Model) => Option.some(model.createDialog),
  write: (model, createDialog) => ({ ...model, createDialog }),
  toParentMessage: toCreateDialogMessage,
  foldOutMessage: () => (model) => ({ model }),
});

const create = Command.define("CreatePlatformUser", {
  args: { createRequest: Schema.String },
  messages: [Message.FinishedCreate],
  execute: ({ createRequest }) =>
    Effect.suspend(() => {
      const form = document.getElementById(createFormId);
      if (!(form instanceof HTMLFormElement))
        return Effect.succeed(
          Message.FinishedCreate({
            createRequest,
            error: "Could not read the user form. Try again.",
          }),
        );
      const values = new FormData(form);
      return adminRequest(
        usersPath,
        "Could not create the account. Try again.",
        async () => form.reset(),
        {
          method: "POST",
          body: {
            email: values.get("email"),
            newPassword: values.get("new-password"),
          },
        },
      ).pipe(
        Effect.match({
          onSuccess: () =>
            Message.FinishedCreate({ createRequest, error: null }),
          onFailure: (error) =>
            Message.FinishedCreate({ createRequest, error }),
        }),
      );
    }),
});

const load = Command.define("LoadPlatformUsers", {
  args: { request: Schema.String },
  messages: [Message.Loaded],
  execute: ({ request }) =>
    adminRequest(
      usersPath,
      "Could not load users. Try again.",
      async (response) =>
        Schema.decodeUnknownSync(PlatformUsers)(await response.json()),
    ).pipe(
      Effect.match({
        onSuccess: (users) => Message.Loaded({ request, users, error: null }),
        onFailure: (error) => Message.Loaded({ request, users: null, error }),
      }),
    ),
});

const changeAccount = Command.define("ChangePlatformAccountAccess", {
  args: {
    request: Schema.String,
    accountId: Schema.String,
    kind: AccountAction,
  },
  messages: [Message.Finished],
  execute: ({ request, accountId, kind }) =>
    adminRequest(
      kind === "delete" ? deleteAccountPath : disablePilotPath,
      kind === "delete"
        ? "Could not finish deleting the account. Try again to resume cleanup."
        : "Could not disable the account. Try again.",
      async () => null,
      {
        method: "POST",
        body: { accountId },
      },
    ).pipe(
      Effect.match({
        onSuccess: () =>
          Message.Finished({ request, accountId, kind, error: null }),
        onFailure: (error) =>
          Message.Finished({ request, accountId, kind, error }),
      }),
    ),
});

const loadAssignments = Command.define("LoadUserMailboxAssignments", {
  args: { assignmentRequest: Schema.String, accountId: Schema.String },
  messages: [Message.LoadedAssignments],
  execute: ({ assignmentRequest, accountId }) =>
    adminRequest(
      mailboxAssignmentsApiPath(accountId),
      "Could not load mailbox assignments. Try again.",
      async (response) =>
        Schema.decodeUnknownSync(MailboxAssignments)(await response.json()),
    ).pipe(
      Effect.match({
        onSuccess: (assignments) =>
          Message.LoadedAssignments({
            assignmentRequest,
            assignments,
            error: null,
          }),
        onFailure: (error) =>
          Message.LoadedAssignments({
            assignmentRequest,
            assignments: null,
            error,
          }),
      }),
    ),
});

const saveGrant = Command.define("SaveUserMailboxGrant", {
  args: {
    assignmentRequest: Schema.String,
    accountId: Schema.String,
    method: Schema.Literals(["POST", "PUT", "DELETE"]),
    grant: MailboxGrant,
  },
  messages: [Message.SavedGrant],
  execute: ({ assignmentRequest, accountId, method, grant }) =>
    adminRequest(
      mailboxAssignmentsApiPath(accountId),
      "Could not save the mailbox assignment. Try again.",
      async () => null,
      {
        method,
        body: method === "DELETE" ? { mailboxId: grant.mailboxId } : grant,
      },
    ).pipe(
      Effect.match({
        onSuccess: () =>
          Message.SavedGrant({ assignmentRequest, method, grant, error: null }),
        onFailure: (error) =>
          Message.SavedGrant({ assignmentRequest, method, grant, error }),
      }),
    ),
});

const requestAssignments = (
  model: Model,
  accountId: string,
): Update.Return<Model, Message> => {
  const assignmentRequest = crypto.randomUUID();
  return {
    model: {
      ...model,
      assignments: null,
      assignmentRequest,
      assignmentError: null,
      assignmentStatus: null,
      mailboxToAdd: "",
    },
    commands: [loadAssignments({ assignmentRequest, accountId })],
  };
};

const mutateGrant = (
  model: Model,
  method: "POST" | "PUT" | "DELETE",
  grant: MailboxGrant,
): Update.Return<Model, Message> => {
  const accountId = model.selectedId;
  if (!accountId || model.assignmentRequest) return { model };
  const assignmentRequest = crypto.randomUUID();
  return {
    model: {
      ...model,
      assignmentRequest,
      assignmentError: null,
      assignmentStatus: null,
    },
    commands: [saveGrant({ assignmentRequest, accountId, method, grant })],
  };
};

const FocusList = Command.define("FocusPlatformUsersList", {
  args: { id: Schema.String },
  messages: [Message.Focused],
  execute: ({ id }) =>
    Render.afterCommit.pipe(
      Effect.andThen(
        Effect.sync(() => {
          const list = document.getElementById(listId);
          if (list && !list.inert) {
            (document.getElementById(rowLinkId(id)) ?? list).focus({
              preventScroll: true,
            });
          }
          return Message.Focused();
        }),
      ),
    ),
});

const FocusDetail = Command.define("FocusPlatformUserDetail", {
  messages: [Message.Focused],
  execute: focus(".settings-user-detail", { preventScroll: true }).pipe(
    Effect.ignore,
    Effect.as(Message.Focused()),
  ),
});

const ReturnToUsers = Command.define("ReturnToPlatformUsers", {
  messages: [Message.Focused],
  execute: Navigation.replaceUrl(settingsSectionPath("users")).pipe(
    Effect.as(Message.Focused()),
  ),
});

const reload = (model: Model): Update.Return<Model, Message> => {
  const request = crypto.randomUUID();
  return {
    model: { ...model, request, loadError: null },
    commands: [load({ request })],
  };
};

export const update = (
  model: Model,
  message: Message,
): Update.Return<Model, Message> => {
  if ("request" in message && message.request !== model.request)
    return { model };
  if (
    "assignmentRequest" in message &&
    message.assignmentRequest !== model.assignmentRequest
  )
    return { model };
  return Message.match<Update.Return<Model, Message>>(message, {
    Opened: ({ id }) =>
      Update.combine<Model, Message>(model, [
        (current) => {
          if (id === current.selectedId) return { model: current };
          const closed = foldDialog(current, Dialog.Message.Unmounted());
          const next = {
            ...closed.model,
            selectedId: id,
            action: null,
            assignments: null,
            assignmentRequest: null,
            assignmentError: null,
            assignmentStatus: null,
            mailboxToAdd: "",
            error: null,
            status: null,
          };
          return {
            model: next,
            commands: [
              ...(closed.commands ?? []),
              ...(id === null && current.selectedId
                ? [FocusList({ id: current.selectedId })]
                : []),
            ],
          };
        },
        (next) =>
          id !== model.selectedId &&
          id !== null &&
          selectedUser(next) &&
          !selectedUser(next)?.deleting
            ? requestAssignments(next, id)
            : { model: next },
        (next) =>
          !next.users && !next.request ? reload(next) : { model: next },
      ]),
    Requested: () => (model.request ? { model } : reload(model)),
    Left: () => {
      const closed = Update.combine<Model, Message>(model, [
        (next) => foldDialog(next, Dialog.Message.Unmounted()),
        (next) => foldCreateDialog(next, Dialog.Message.Unmounted()),
      ]);
      return { ...closed, model: { ...initial, layout: model.layout } };
    },
    ChangedLayoutWidth: ({ wide }) => ({
      model:
        wide === model.layout.wide
          ? model
          : { ...model, layout: { ...model.layout, wide } },
    }),
    ToggledSplitView: () => {
      if (!model.layout.wide) return { model };
      const split = !model.layout.split;
      return {
        model: { ...model, layout: { ...model.layout, split } },
        commands: [SaveWorkspaceSplitView({ key: splitViewKey, split })],
      };
    },
    FinishedSavingSplitView: () => ({ model }),
    RetriedAssignments: () =>
      model.selectedId && model.assignmentError && !model.assignmentRequest
        ? requestAssignments(model, model.selectedId)
        : { model },
    ChoseMailbox: ({ id }) => ({ model: { ...model, mailboxToAdd: id } }),
    AddedMailbox: () => {
      if (!model.mailboxToAdd) return { model };
      return mutateGrant(model, "POST", {
        mailboxId: model.mailboxToAdd,
        canRead: true,
        canSendAs: false,
        canManage: false,
      });
    },
    EditedGrant: ({ grant }) => mutateGrant(model, "PUT", grant),
    RevokedGrant: ({ mailboxId }) => {
      const grant = model.assignments?.grants.find(
        (entry) => entry.mailboxId === mailboxId,
      );
      return grant ? mutateGrant(model, "DELETE", grant) : { model };
    },
    LoadedAssignments: ({ assignments, error }) => ({
      model: {
        ...model,
        assignments,
        assignmentRequest: null,
        assignmentError: error,
      },
    }),
    SavedGrant: ({ method, grant, error }) => {
      const next = {
        ...model,
        assignmentRequest: null,
        assignmentError: error,
      };
      if (error || !model.assignments) return { model: next };
      const grants = model.assignments.grants.filter(
        ({ mailboxId }) => mailboxId !== grant.mailboxId,
      );
      return {
        model: {
          ...next,
          assignments: {
            ...model.assignments,
            grants: method === "DELETE" ? grants : [...grants, grant],
          },
          mailboxToAdd: method === "POST" ? "" : model.mailboxToAdd,
          assignmentStatus:
            method === "DELETE"
              ? "Mailbox assignment revoked."
              : "Mailbox assignment saved.",
        },
      };
    },
    RequestedCreate: () =>
      foldCreateDialog(
        { ...model, createError: null, createStatus: null, deleteStatus: null },
        Dialog.Message.RequestedOpen(),
      ),
    SubmittedCreate: () => {
      if (!model.createDialog.isOpen || model.createRequest) return { model };
      const createRequest = crypto.randomUUID();
      return {
        model: { ...model, createRequest, createError: null },
        commands: [create({ createRequest })],
      };
    },
    GotCreateDialogMessage: ({ message }) =>
      message._tag === "RequestedClose" && model.createRequest
        ? { model }
        : foldCreateDialog(model, message),
    FinishedCreate: ({ createRequest, error }) => {
      if (createRequest !== model.createRequest) return { model };
      const next = { ...model, createRequest: null, createError: error };
      if (error) return { model: next };
      return Update.combine({ ...next, createStatus: "Account created." }, [
        (current) => foldCreateDialog(current, Dialog.Message.RequestedClose()),
        reload,
      ]);
    },
    RequestedAction: ({ id, kind }) => {
      const user = selectedUser(model);
      if (
        model.request ||
        model.action ||
        user?.id !== id ||
        (kind === "delete" ? id === instanceOwnerId : !user.canDisable)
      )
        return { model };
      return foldDialog(
        {
          ...model,
          action: { id, kind },
          error: null,
          status: null,
          deleteStatus: null,
        },
        Dialog.Message.RequestedOpen(),
      );
    },
    ConfirmedAction: () => {
      if (model.request || !model.dialog.isOpen || !model.action)
        return { model };
      const request = crypto.randomUUID();
      return {
        model: { ...model, request },
        commands: [
          changeAccount({
            request,
            accountId: model.action.id,
            kind: model.action.kind,
          }),
        ],
      };
    },
    GotDialogMessage: ({ message }) => {
      switch (message._tag) {
        case "RequestedClose":
          return model.request ? { model } : foldDialog(model, message);
        case "CompletedCloseDialog":
          return {
            model: { ...model, action: null },
            ...(model.status || model.error
              ? { commands: [FocusDetail()] }
              : {}),
          };
        case "Unmounted":
          return foldDialog(model, message);
        case "FailedShowDialog":
        case "FailedAcquireResources":
          return foldDialog({ ...model, action: null }, message);
        default:
          return foldDialog(model, message);
      }
    },
    Loaded: ({ users, error }) => {
      const next = { ...model, users, request: null, loadError: error };
      const selected = selectedUser(next);
      return selected &&
        !selected.deleting &&
        !model.assignments &&
        !model.assignmentRequest &&
        !model.assignmentError
        ? requestAssignments(next, selected.id)
        : { model: next };
    },
    Finished: ({ accountId, kind, error }) => {
      const stillSelected = accountId === model.selectedId;
      const deleted = kind === "delete" && !error;
      return Update.combine(
        {
          ...model,
          users:
            deleted && model.users
              ? model.users.filter(({ id }) => id !== accountId)
              : model.users,
          request: null,
          action: model.dialog.isOpen ? model.action : null,
          deleteStatus: deleted ? "Account deleted." : model.deleteStatus,
          error: stillSelected ? error : null,
          status:
            stillSelected && !error && kind === "disable"
              ? "Account disabled."
              : null,
        },
        [
          (next) =>
            next.dialog.isOpen
              ? foldDialog(next, Dialog.Message.RequestedClose())
              : { model: next },
          reload,
          (next) => ({
            model: next,
            ...(deleted && stillSelected
              ? { commands: [ReturnToUsers()] }
              : {}),
          }),
        ],
      );
    },
    Mounted: () => ({ model }),
    Focused: () => ({ model }),
  });
};

const permissions = [
  ["canRead", "Read"],
  ["canSendAs", "Send as"],
  ["canManage", "Manage shared mail"],
] as const;

const assignmentsView = (
  model: Model,
  accountId: string,
  h: HtmlBuilder<Message>,
) => {
  const { assignments, assignmentError } = model;
  const owner = accountId === instanceOwnerId;
  const busy = model.assignmentRequest !== null;
  const rows =
    assignments?.mailboxes.flatMap((mailbox) => {
      const grant = owner
        ? {
            mailboxId: mailbox.id,
            canRead: true,
            canSendAs: mailbox.sendAvailable,
            canManage: true,
          }
        : assignments.grants.find(({ mailboxId }) => mailboxId === mailbox.id);
      return grant ? [{ mailbox, grant }] : [];
    }) ?? [];
  const available =
    assignments?.mailboxes.filter(
      ({ id }) => !assignments.grants.some(({ mailboxId }) => mailboxId === id),
    ) ?? [];

  return h.section(
    [h.Class("settings-section"), h.AriaLabelledBy("assigned-mailboxes")],
    [
      h.h3([h.Id("assigned-mailboxes")], ["Assigned mailboxes"]),
      alert(
        { message: assignmentError, severity: "error", announcement: "alert" },
        h,
      ),
      alert(
        {
          message: model.assignmentStatus,
          severity: "success",
          announcement: "status",
        },
        h,
      ),
      ...(!assignments
        ? assignmentError
          ? [
              button(
                {
                  onClick: Message.RetriedAssignments(),
                  children: ["Retry loading assignments"],
                },
                h,
              ),
            ]
          : [spinner("Loading mailbox assignments…", h)]
        : [
            ...(owner
              ? [h.p([], ["The owner has access through mailbox ownership."])]
              : []),
            ...(rows.length
              ? [
                  h.div(
                    [
                      h.Class("settings-mail-table-wrapper"),
                      h.Role("region"),
                      h.AriaLabelledBy("assigned-mailboxes"),
                      h.Tabindex(0),
                    ],
                    [
                      h.table(
                        [
                          h.Class("settings-mail-table"),
                          h.AriaLabelledBy("assigned-mailboxes"),
                        ],
                        [
                          h.thead(
                            [],
                            [
                              h.tr(
                                [],
                                [
                                  h.th([h.Scope("col")], ["Address"]),
                                  ...permissions.map(([, label]) =>
                                    h.th([h.Scope("col")], [label]),
                                  ),
                                  ...(owner
                                    ? []
                                    : [
                                        h.th(
                                          [
                                            h.Scope("col"),
                                            h.AriaLabel("Actions"),
                                          ],
                                          [],
                                        ),
                                      ]),
                                ],
                              ),
                            ],
                          ),
                          h.tbody(
                            [],
                            rows.map(({ mailbox, grant }) =>
                              h.tr(
                                [h.Key(mailbox.id)],
                                [
                                  h.th([h.Scope("row")], [mailbox.address]),
                                  ...permissions.map(([permission, label]) =>
                                    h.td(
                                      [],
                                      [
                                        owner
                                          ? grant[permission]
                                            ? "Yes"
                                            : "Unavailable"
                                          : checkbox(
                                              {
                                                id: `mailbox-${mailbox.id}-${permission}`,
                                                label: `${label} for ${mailbox.address}`,
                                                checked: grant[permission],
                                                disabled:
                                                  busy ||
                                                  (permission === "canSendAs" &&
                                                    !mailbox.sendAvailable),
                                                onToggle: (checked) =>
                                                  Message.EditedGrant({
                                                    grant: {
                                                      ...grant,
                                                      [permission]: checked,
                                                    },
                                                  }),
                                              },
                                              h,
                                            ),
                                      ],
                                    ),
                                  ),
                                  ...(owner
                                    ? []
                                    : [
                                        h.td(
                                          [],
                                          [
                                            button(
                                              {
                                                variant: "ghost",
                                                size: "sm",
                                                ariaLabel: `Revoke ${mailbox.address}`,
                                                disabled: busy,
                                                onClick: Message.RevokedGrant({
                                                  mailboxId: mailbox.id,
                                                }),
                                                children: ["Revoke"],
                                              },
                                              h,
                                            ),
                                          ],
                                        ),
                                      ]),
                                ],
                              ),
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                ]
              : [h.p([], ["No mailboxes assigned."])]),
            ...(!owner && available.length
              ? [
                  h.form(
                    [
                      h.Class("settings-tag-form"),
                      h.OnSubmit(Message.AddedMailbox()),
                    ],
                    [
                      nativeSelect(
                        {
                          label: "Mailbox to assign",
                          options: [
                            { value: "", label: "Choose a mailbox" },
                            ...available.map(({ id, address }) => ({
                              value: id,
                              label: address,
                            })),
                          ],
                          value: model.mailboxToAdd,
                          disabled: busy,
                          onChange: (id) => Message.ChoseMailbox({ id }),
                        },
                        h,
                      ),
                      button(
                        {
                          type: "submit",
                          disabled: busy || !model.mailboxToAdd,
                          children: ["Assign mailbox"],
                        },
                        h,
                      ),
                    ],
                  ),
                ]
              : []),
          ]),
    ],
  );
};

const userStatus = (user: (typeof PlatformUsers.Type)[number]) => {
  const status = user.deleting
    ? "Deletion in progress"
    : user.active
      ? "Active"
      : "Disabled";
  return user.id === instanceOwnerId ? `Owner · ${status}` : status;
};

const FocusOpenedDetail = Mount.define("FocusOpenedUserDetail", {
  messages: [Message.Mounted],
  execute: ({ element }) =>
    Effect.sync(() => {
      if (element instanceof HTMLElement)
        element.focus({ preventScroll: true });
      return Message.Mounted();
    }),
});

const usersStatusView = (model: Model, h: HtmlBuilder<Message>) =>
  model.loadError
    ? h.div(
        [h.Class("settings-section")],
        [
          alert(
            {
              message: model.loadError,
              severity: "error",
              announcement: "alert",
            },
            h,
          ),
          h.div(
            [],
            [
              button(
                {
                  variant: "outline",
                  onClick: Message.Requested(),
                  children: ["Retry loading users"],
                },
                h,
              ),
            ],
          ),
        ],
      )
    : model.users
      ? h.p([], ["No users yet."])
      : h.div([h.Class("settings-loading")], [spinner("Loading users…", h)]);

const createUserDialog = (model: Model, h: HtmlBuilder<Message>) => {
  const busy = model.createRequest !== null;
  return Dialog.view(
    {
      model: model.createDialog,
      title: "Create user",
      showCloseButton: false,
      toParentMessage: toCreateDialogMessage,
      content: (initialFocus) =>
        h.form(
          [
            h.Id(createFormId),
            h.Class("account-form"),
            h.Method("post"),
            h.OnSubmit(Message.SubmittedCreate()),
          ],
          [
            field(
              "Email address",
              input(
                [
                  h.Name("email"),
                  h.Type("email"),
                  h.Autocomplete("off"),
                  h.Required(true),
                  h.Maxlength(320),
                  h.Readonly(busy),
                  ...initialFocus,
                ],
                h,
              ),
              h,
            ),
            field(
              "Initial password",
              input(
                [
                  h.Name("new-password"),
                  h.Type("password"),
                  h.Autocomplete("new-password"),
                  h.Required(true),
                  h.Maxlength(4096),
                  h.Readonly(busy),
                  h.AriaDescribedBy("create-user-password-hint"),
                ],
                h,
              ),
              h,
            ),
            h.p(
              [h.Id("create-user-password-hint"), h.Class("account-hint")],
              ["Use at least 15 characters."],
            ),
            alert(
              {
                message: model.createError,
                severity: "error",
                announcement: "alert",
              },
              h,
            ),
            Dialog.footer(
              [
                button(
                  {
                    variant: "outline",
                    disabled: busy,
                    onClick: toCreateDialogMessage(
                      Dialog.Message.RequestedClose(),
                    ),
                    children: ["Cancel"],
                  },
                  h,
                ),
                button(
                  {
                    type: "submit",
                    disabled: busy,
                    focusableWhenDisabled: true,
                    attributes: [h.AriaBusy(busy)],
                    children: [busy ? "Creating…" : "Create user"],
                  },
                  h,
                ),
              ],
              h,
            ),
          ],
        ),
    },
    h,
  );
};

export const listView = Submodel.defineView<Model, Message>((model, h) =>
  h.section(
    [
      h.Id(listId),
      h.Class("workspace-list settings-users-list"),
      h.AriaLabel("Users"),
      h.Tabindex(-1),
      h.Inert(!isListVisible(model)),
      h.OnMount(WatchWorkspaceWidth()),
    ],
    [
      h.div(
        [h.Class("workspace-results")],
        [
          alert(
            {
              message: model.deleteStatus ?? model.createStatus,
              severity: "success",
              announcement: "status",
            },
            h,
          ),
          ...(model.users?.length
            ? [
                itemGroup(
                  model.users.map((user) =>
                    item(
                      {
                        key: user.id,
                        href: userSettingsPath(user.id),
                        title: user.email ?? "No sign-in email",
                        description: h.span([], [userStatus(user)]),
                        media: profileAvatar(
                          h,
                          user.profile,
                          user.email ?? "",
                          {
                            imageMounted: Message.Mounted(),
                          },
                        ),
                        linkAttributes: [
                          h.Id(rowLinkId(user.id)),
                          ...(user.id === model.selectedId
                            ? [h.AriaCurrent("page")]
                            : []),
                        ],
                      },
                      h,
                    ),
                  ),
                  h,
                ),
              ]
            : isListVisible(model)
              ? [
                  h.div(
                    [h.Class("settings-content")],
                    [usersStatusView(model, h)],
                  ),
                ]
              : []),
        ],
      ),
      createUserDialog(model, h),
    ],
  ),
);

export const detailView = Submodel.defineView<Model, Message>((model, h) => {
  const selected = selectedUser(model);
  const target = model.users?.find(({ id }) => id === model.action?.id);
  const deleting = model.action?.kind === "delete";
  const identity =
    target?.email ?? target?.profile?.name ?? target?.id ?? "This user";
  const actionLabel = deleting
    ? target?.deleting
      ? "Retry deletion"
      : "Delete account"
    : "Disable account";
  const busy = model.request !== null;
  return h.article(
    [
      h.Key(model.selectedId ?? ""),
      h.Class("workspace-detail settings-user-detail"),
      h.AriaLabel("User details"),
      h.Tabindex(-1),
      h.OnMount(FocusOpenedDetail()),
    ],
    [
      h.div(
        [h.Class("settings-content")],
        selected
          ? [
              h.section(
                [
                  h.Class("settings-section"),
                  h.AriaLabelledBy("selected-user"),
                ],
                [
                  h.h2(
                    [h.Id("selected-user")],
                    [selected.email ?? "No sign-in email"],
                  ),
                  h.div(
                    [h.Class("settings-user-detail-header")],
                    [
                      h.p([], [userStatus(selected)]),
                      ...(selected.canDisable
                        ? [
                            button(
                              {
                                size: "sm",
                                variant: "outline",
                                disabled: busy,
                                ariaLabel: `Disable account for ${selected.email ?? "this user"}`,
                                onClick: Message.RequestedAction({
                                  id: selected.id,
                                  kind: "disable",
                                }),
                                children: ["Disable account"],
                              },
                              h,
                            ),
                          ]
                        : []),
                      ...(selected.id !== instanceOwnerId
                        ? [
                            button(
                              {
                                size: "sm",
                                variant: "destructive",
                                disabled: busy,
                                onClick: Message.RequestedAction({
                                  id: selected.id,
                                  kind: "delete",
                                }),
                                children: [
                                  selected.deleting
                                    ? "Retry deletion"
                                    : "Delete account",
                                ],
                              },
                              h,
                            ),
                          ]
                        : []),
                    ],
                  ),
                  alert(
                    {
                      message: model.error,
                      severity: "error",
                      announcement: "alert",
                    },
                    h,
                  ),
                  alert(
                    {
                      message: model.status,
                      severity: "success",
                      announcement: "status",
                    },
                    h,
                  ),
                ],
              ),
              ...(selected.deleting
                ? []
                : [assignmentsView(model, selected.id, h)]),
            ]
          : model.users
            ? [h.p([], ["Account not found."])]
            : isListVisible(model)
              ? []
              : [usersStatusView(model, h)],
      ),
      Dialog.view(
        {
          model: model.dialog,
          title: deleting ? "Permanently delete account?" : "Disable account?",
          alertDescription: deleting
            ? `Permanently delete ${identity} and their data? Their direct conversations will be deleted for both participants, and their messages will be removed from shared channels.`
            : `${identity} will lose access. Their sessions and connected credentials will be revoked.`,
          toParentMessage: toDialogMessage,
          content: (initialFocus) =>
            h.form(
              [h.OnSubmit(Message.ConfirmedAction())],
              [
                Dialog.footer(
                  [
                    button(
                      {
                        variant: "outline",
                        disabled: busy,
                        attributes: initialFocus,
                        onClick: toDialogMessage(
                          Dialog.Message.RequestedClose(),
                        ),
                        children: ["Cancel"],
                      },
                      h,
                    ),
                    button(
                      {
                        type: "submit",
                        variant: "destructive",
                        disabled: busy,
                        focusableWhenDisabled: true,
                        children: [
                          busy
                            ? deleting
                              ? "Deleting…"
                              : "Disabling…"
                            : actionLabel,
                        ],
                      },
                      h,
                    ),
                  ],
                  h,
                ),
              ],
            ),
        },
        h,
      ),
    ],
  );
});
