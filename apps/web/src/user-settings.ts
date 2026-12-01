import {
  alert,
  button,
  checkbox,
  Dialog,
  nativeSelect,
  spinner,
} from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import { Command, Submodel, Update } from "foldkit";
import { focus } from "foldkit/dom";
import type { HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import {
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

export const Model = Schema.Struct({
  users: Schema.NullOr(PlatformUsers),
  request: Schema.NullOr(Schema.String),
  disablingId: Schema.NullOr(Schema.String),
  selectedId: Schema.NullOr(Schema.String),
  assignments: Schema.NullOr(MailboxAssignments),
  assignmentRequest: Schema.NullOr(Schema.String),
  assignmentError: Schema.NullOr(Schema.String),
  assignmentStatus: Schema.NullOr(Schema.String),
  mailboxToAdd: Schema.String,
  error: Schema.NullOr(Schema.String),
  loadError: Schema.NullOr(Schema.String),
  status: Schema.NullOr(Schema.String),
  dialog: Dialog.Model,
});
type Model = typeof Model.Type;

export const initial: Model = {
  users: null,
  request: null,
  disablingId: null,
  selectedId: null,
  assignments: null,
  assignmentRequest: null,
  assignmentError: null,
  assignmentStatus: null,
  mailboxToAdd: "",
  error: null,
  loadError: null,
  status: null,
  dialog: Dialog.init({ id: "disable-platform-account" }),
};

export const Message = defineMessageUnion({
  Requested: {},
  Left: {},
  SelectedUser: { id: Schema.String },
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
  RequestedDisable: { id: Schema.String },
  ConfirmedDisable: {},
  GotDialogMessage: { message: Dialog.Message },
  Loaded: {
    request: Schema.String,
    users: Schema.NullOr(PlatformUsers),
    error: Schema.NullOr(Schema.String),
  },
  Finished: { request: Schema.String, error: Schema.NullOr(Schema.String) },
  MountedAvatar: {},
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

const disable = Command.define("DisablePilotAccount", {
  args: { request: Schema.String, accountId: Schema.String },
  messages: [Message.Finished],
  execute: ({ request, accountId }) =>
    adminRequest(
      disablePilotPath,
      "Could not disable the account. Try again.",
      async () => null,
      {
        method: "POST",
        body: { accountId },
      },
    ).pipe(
      Effect.match({
        onSuccess: () => Message.Finished({ request, error: null }),
        onFailure: (error) => Message.Finished({ request, error }),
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

const selectUser = (
  model: Model,
  accountId: string,
): Update.Return<Model, Message> => {
  const assignmentRequest = crypto.randomUUID();
  return {
    model: {
      ...model,
      selectedId: accountId,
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

const focusUsers = Command.define("FocusPlatformUsers", {
  messages: [Message.Focused],
  execute: focus("#platform-users", { preventScroll: true }).pipe(
    Effect.ignore,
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
    Requested: () => (model.request ? { model } : reload(model)),
    Left: () => ({
      ...foldDialog(model, Dialog.Message.Unmounted()),
      model: initial,
    }),
    SelectedUser: ({ id }) =>
      model.users?.some((user) => user.id === id) &&
      (id !== model.selectedId || model.assignmentError)
        ? selectUser(model, id)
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
    RequestedDisable: ({ id }) =>
      model.request ||
      model.disablingId ||
      !model.users?.some((user) => user.id === id && user.canDisable)
        ? { model }
        : foldDialog(
            { ...model, disablingId: id, error: null, status: null },
            Dialog.Message.RequestedOpen(),
          ),
    ConfirmedDisable: () => {
      if (model.request || !model.dialog.isOpen || !model.disablingId)
        return { model };
      const request = crypto.randomUUID();
      return {
        model: { ...model, request },
        commands: [disable({ request, accountId: model.disablingId })],
      };
    },
    GotDialogMessage: ({ message }) => {
      switch (message._tag) {
        case "RequestedClose":
          return model.request ? { model } : foldDialog(model, message);
        case "CompletedCloseDialog":
          return {
            model: { ...model, disablingId: null },
            ...(model.status || model.error
              ? { commands: [focusUsers()] }
              : {}),
          };
        case "Unmounted":
        case "FailedShowDialog":
        case "FailedAcquireResources":
          return foldDialog({ ...model, disablingId: null }, message);
        default:
          return foldDialog(model, message);
      }
    },
    Loaded: ({ users, error }) => {
      const next = { ...model, users, request: null, loadError: error };
      if (!users?.length || users.some(({ id }) => id === model.selectedId))
        return { model: next };
      return selectUser(next, users[0]!.id);
    },
    Finished: ({ error }) =>
      Update.combine(
        {
          ...model,
          request: null,
          error,
          status: error ? null : "Account disabled.",
        },
        [(next) => foldDialog(next, Dialog.Message.RequestedClose()), reload],
      ),
    MountedAvatar: () => ({ model }),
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
                  onClick: Message.SelectedUser({ id: accountId }),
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
                    [h.Class("settings-mail-table-wrapper")],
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
  const status = user.active ? "Active" : "Disabled";
  return user.id === instanceOwnerId ? `Owner · ${status}` : status;
};

export const view = Submodel.defineView<Model, Message>((model, h) => {
  const selected = model.users?.find(({ id }) => id === model.selectedId);
  const disabling = model.users?.find(({ id }) => id === model.disablingId);
  const busy = model.request !== null;
  return h.section(
    [
      h.Id("platform-users"),
      h.Class("settings-section"),
      h.AriaLabel("Platform users"),
      h.Tabindex(-1),
    ],
    [
      alert(
        { message: model.error, severity: "error", announcement: "alert" },
        h,
      ),
      alert(
        { message: model.status, severity: "success", announcement: "status" },
        h,
      ),
      ...(model.loadError
        ? [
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
          ]
        : !model.users
          ? [
              h.div(
                [h.Class("settings-loading")],
                [spinner("Loading users…", h)],
              ),
            ]
          : [
              h.div(
                [h.Class("settings-users")],
                [
                  h.ul(
                    [h.Class("settings-user-list"), h.AriaLabel("Users")],
                    model.users.map((user) => {
                      const { id, email, profile } = user;
                      return h.li(
                        [h.Key(id)],
                        [
                          h.button(
                            [
                              h.Type("button"),
                              h.Class("settings-user-option"),
                              h.AriaPressed(String(id === model.selectedId)),
                              h.OnClick(Message.SelectedUser({ id })),
                            ],
                            [
                              profileAvatar(h, profile, email ?? "", {
                                imageMounted: Message.MountedAvatar(),
                              }),
                              h.span(
                                [],
                                [
                                  h.strong([], [email ?? "No sign-in email"]),
                                  h.span(
                                    [h.Class("settings-user-status")],
                                    [userStatus(user)],
                                  ),
                                ],
                              ),
                            ],
                          ),
                        ],
                      );
                    }),
                  ),
                  ...(selected
                    ? [
                        h.section(
                          [
                            h.Class("settings-section settings-user-detail"),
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
                                          onClick: Message.RequestedDisable({
                                            id: selected.id,
                                          }),
                                          children: ["Disable account"],
                                        },
                                        h,
                                      ),
                                    ]
                                  : []),
                              ],
                            ),
                            assignmentsView(model, selected.id, h),
                          ],
                        ),
                      ]
                    : []),
                ],
              ),
            ]),
      Dialog.view(
        {
          model: model.dialog,
          title: "Disable account?",
          alertDescription: `${disabling?.email ?? "This user"} will lose access. Their sessions and connected credentials will be revoked.`,
          toParentMessage: toDialogMessage,
          content: (initialFocus) =>
            h.form(
              [h.OnSubmit(Message.ConfirmedDisable())],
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
                        children: [busy ? "Disabling…" : "Disable account"],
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
