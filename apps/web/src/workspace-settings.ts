import {
  alert,
  button,
  alertDialog,
  field,
  input,
  item,
  itemGroup,
  spinner,
} from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import { Command, Submodel, Update } from "foldkit";
import { focus } from "foldkit/dom";
import type { HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import { itemsAccountHeader } from "./item-sync-contract.ts";
import * as Name from "./settings-name.ts";
import { view as nameView } from "./settings-name-view.ts";
import {
  settingsSectionPath,
  workspaceSettingsPath,
} from "./settings-route.ts";
import {
  acceptWorkspaceInvitationApi,
  AddWorkspaceMember,
  CreateWorkspace,
  leaveWorkspaceApi,
  workspaceApi,
  WorkspaceDetail,
  WorkspaceId,
  workspaceInvitationsApi,
  workspaceInviteRecipientUnavailable,
  WorkspaceList,
  workspaceMemberApi,
  workspaceMembersApi,
  workspaceNameLimit,
  workspacesApi,
} from "./workspaces-contract.ts";

const Action = defineMessageUnion({
  Create: { name: Schema.String },
  Invite: { workspaceId: WorkspaceId, email: Schema.String },
  Add: { workspaceId: WorkspaceId, email: Schema.String },
  Accept: { invitationId: WorkspaceId },
  Remove: { workspaceId: WorkspaceId, accountId: Schema.String },
  Leave: { workspaceId: WorkspaceId },
});
type Action = typeof Action.Type;

const ViewData = Schema.Union([WorkspaceList, WorkspaceDetail]);
const Resource = Schema.NullOr(WorkspaceId);
const Member = WorkspaceDetail.fields.members.value;
const MemberEmailError = Schema.Struct({
  error: Schema.String,
  suggestAccountInvitation: Schema.Boolean,
});

export const Model = Schema.Struct({
  accountId: Schema.NullOr(Schema.String),
  workspaceId: Resource,
  data: Schema.NullOr(ViewData),
  request: Schema.NullOr(WorkspaceId),
  value: Schema.String,
  error: Schema.NullOr(Schema.String),
  memberEmailError: Schema.NullOr(MemberEmailError),
  names: Schema.Record(Schema.String, Name.Draft),
  refreshNames: Schema.Boolean,
  status: Schema.NullOr(Schema.String),
  removing: Schema.NullOr(Member),
  removeDialogOpen: Schema.Boolean,
});
type Model = typeof Model.Type;

export const initial: Model = {
  accountId: null,
  workspaceId: null,
  data: null,
  request: null,
  value: "",
  error: null,
  memberEmailError: null,
  names: {},
  refreshNames: false,
  status: null,
  removing: null,
  removeDialogOpen: false,
};

export const Message = defineMessageUnion({
  Requested: { workspaceId: Resource },
  Left: {},
  Changed: { value: Schema.String },
  Submitted: {},
  SubmittedAdd: {},
  GotNameMessage: { workspaceId: WorkspaceId, message: Name.Message },
  Accepted: { invitationId: WorkspaceId },
  RequestedRemove: { accountId: Schema.String },
  RequestedLeave: {},
  ConfirmedRemove: {},
  DismissedRemoveDialog: {},
  ClosedRemoveDialog: {},
  Loaded: { request: WorkspaceId, data: ViewData },
  Saved: { request: WorkspaceId, action: Action },
  Failed: {
    request: WorkspaceId,
    error: Schema.String,
    loading: Schema.Boolean,
    accessRemoved: Schema.optionalKey(Schema.Boolean),
  },
  SignedOut: { request: WorkspaceId },
  MemberEmailFailed: {
    request: WorkspaceId,
    email: Schema.String,
    ...MemberEmailError.fields,
  },
  Focused: {},
});
type Message = typeof Message.Type;
export type OutMessage = { _tag: "SignedOut" };
type Result = Update.ReturnWithOutMessage<Model, Message, OutMessage>;

export const hasUnsavedChanges = (model: Model) =>
  Object.entries(model.names).some(([id, draft]) =>
    Name.hasUnsavedChanges(draft, Name.workspace(id)),
  );

const toNameMessage = (workspaceId: string) => (message: Name.Message) =>
  Message.GotNameMessage({ workspaceId, message });

const responseError = Schema.Struct({
  error: Schema.String,
  code: Schema.optionalKey(Schema.String),
});
const failed = "Could not connect to Workspaces. Try again.";
const load = Command.define("LoadWorkspaces", {
  args: {
    request: WorkspaceId,
    workspaceId: Resource,
    accountId: Schema.String,
  },
  messages: [Message.Loaded, Message.Failed, Message.SignedOut],
  execute: ({ request, workspaceId, accountId }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(
        workspaceId ? workspaceApi(workspaceId) : workspacesApi,
        {
          headers: { [itemsAccountHeader]: accountId },
          signal,
        },
      );
      if (response.status === 401) return Message.SignedOut({ request });
      const body: unknown = await response.json();
      if (!response.ok)
        return Message.Failed({
          request,
          loading: true,
          accessRemoved: response.status === 403 || response.status === 404,
          error: Schema.decodeUnknownSync(responseError)(body).error,
        });
      const data = workspaceId
        ? Schema.decodeUnknownSync(WorkspaceDetail)(body)
        : Schema.decodeUnknownSync(WorkspaceList)(body);
      return Message.Loaded({ request, data });
    }).pipe(
      Effect.orElseSucceed(() =>
        Message.Failed({ request, error: failed, loading: true }),
      ),
    ),
});

const save = Command.define("SaveWorkspaceSettings", {
  args: { request: WorkspaceId, action: Action, accountId: Schema.String },
  messages: [
    Message.Saved,
    Message.Failed,
    Message.SignedOut,
    Message.MemberEmailFailed,
  ],
  execute: ({ request, action, accountId }) => {
    const failure = (error: string) =>
      Message.Failed({ request, loading: false, error });
    return Effect.tryPromise(async (signal) => {
      const [url, method, body] = Action.match<
        readonly [string, string, object?]
      >(action, {
        Create: ({ name }) => [workspacesApi, "POST", { name }],
        Invite: ({ workspaceId, email }) => [
          workspaceInvitationsApi(workspaceId),
          "POST",
          { email },
        ],
        Add: ({ workspaceId, email }) => [
          workspaceMembersApi(workspaceId),
          "POST",
          { email },
        ],
        Accept: ({ invitationId }) => [
          acceptWorkspaceInvitationApi(invitationId),
          "POST",
        ],
        Remove: ({ workspaceId, accountId }) => [
          workspaceMemberApi(workspaceId, accountId),
          "DELETE",
        ],
        Leave: ({ workspaceId }) => [leaveWorkspaceApi(workspaceId), "DELETE"],
      });
      const response = await fetch(url, {
        method,
        headers: {
          [itemsAccountHeader]: accountId,
          "x-effect-auth-csrf": "1",
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal,
      });
      if (response.ok) return Message.Saved({ request, action });
      if (response.status === 401) return Message.SignedOut({ request });
      const { error, code } = Schema.decodeUnknownSync(responseError)(
        await response.json(),
      );
      const suggestAccountInvitation =
        action._tag === "Invite" &&
        response.status === 404 &&
        code === workspaceInviteRecipientUnavailable;
      if (action._tag === "Add" || action._tag === "Invite")
        return Message.MemberEmailFailed({
          request,
          email: action.email,
          error,
          suggestAccountInvitation,
        });
      return failure(error);
    }).pipe(Effect.orElseSucceed(() => failure(failed)));
  },
});

const focusInvite = Command.define("FocusWorkspaceInvite", {
  messages: [Message.Focused],
  execute: focus("#workspace-invite-email", { preventScroll: true }).pipe(
    Effect.ignore,
    Effect.as(Message.Focused()),
  ),
});

const reload = (
  model: Model,
  workspaceId = model.workspaceId,
): Update.Return<Model, Message> => {
  if (model.accountId === null) return { model };
  const request = crypto.randomUUID();
  return {
    model: { ...model, workspaceId, request, error: null, refreshNames: false },
    commands: [load({ request, workspaceId, accountId: model.accountId })],
  };
};

const submit = (
  model: Model,
  action: Action,
): Update.Return<Model, Message> => {
  if (model.accountId === null) return { model };
  const request = crypto.randomUUID();
  return {
    model: {
      ...model,
      request,
      error: null,
      memberEmailError:
        action._tag === "Invite" || action._tag === "Add"
          ? null
          : model.memberEmailError,
      status: null,
    },
    commands: [save({ request, action, accountId: model.accountId })],
  };
};

const statusFor = {
  Create: "Workspace created.",
  Invite: "Invitation sent.",
  Add: "Member added.",
  Accept: "Invitation accepted.",
  Remove: "Member removed.",
  Leave: "You left the workspace.",
} satisfies Record<Action["_tag"], string>;

const markAccessRemoved = (model: Model) => {
  const id = model.workspaceId;
  const draft = id ? model.names[id] : undefined;
  return id && draft
    ? { ...model.names, [id]: Name.accessRemoved(draft) }
    : model.names;
};

const editName = (
  model: Model,
  workspaceId: string,
  message: Name.Message,
): Result => {
  const { data } = model;
  const detail =
    data && "members" in data && data.id === workspaceId ? data : null;
  if (
    (message._tag === "Edited" || message._tag === "Blurred") &&
    detail?.role !== "owner"
  )
    return { model };

  const readOnly = detail?.role === "member";
  const { draft, commands, snapshot, signedOut } = Name.update(
    model.names[workspaceId] ?? null,
    message,
    Name.workspace(workspaceId, model.accountId ?? undefined),
    detail,
    readOnly,
  );
  const names = { ...model.names };
  if (draft) names[workspaceId] = readOnly ? Name.accessRemoved(draft) : draft;
  else delete names[workspaceId];

  let next = { ...model, names };
  if (snapshot && typeof snapshot.revision === "number") {
    next = { ...next, refreshNames: model.request !== null };
    if (detail)
      next.data = {
        ...detail,
        name: snapshot.name,
        revision: snapshot.revision,
      };
    else if (
      data &&
      "workspaces" in data &&
      (data.initialWorkspace?.id === workspaceId ||
        data.workspaces.some((workspace) => workspace.id === workspaceId))
    ) {
      next.data = {
        ...data,
        initialWorkspace:
          data.initialWorkspace?.id === workspaceId
            ? { ...data.initialWorkspace, name: snapshot.name }
            : data.initialWorkspace,
        workspaces: data.workspaces.map((workspace) =>
          workspace.id === workspaceId
            ? { ...workspace, name: snapshot.name }
            : workspace,
        ),
      };
      if (!next.request) {
        const refreshing = reload(next);
        return {
          model: refreshing.model,
          commands: [
            ...Command.mapMessages(commands ?? [], toNameMessage(workspaceId)),
            ...(refreshing.commands ?? []),
          ],
        };
      }
    }
  }
  return {
    model: next,
    commands: Command.mapMessages(commands ?? [], toNameMessage(workspaceId)),
    ...(signedOut ? { outMessage: { _tag: "SignedOut" } as const } : {}),
  };
};

export const update = (model: Model, message: Message): Result => {
  if ("request" in message && message.request !== model.request)
    return { model };
  const detail = model.data && "members" in model.data ? model.data : null;
  return Message.match<Result>(message, {
    Left: () => ({
      model: { ...initial, accountId: model.accountId, names: model.names },
    }),
    Requested: ({ workspaceId }) =>
      model.request ? { model } : reload(model, workspaceId),
    Changed: ({ value }) => ({
      model: {
        ...model,
        value,
        error: null,
        memberEmailError: null,
        status: null,
      },
    }),
    Submitted: () => {
      if (model.request || !model.data || model.removing) return { model };
      if (detail?.role === "owner" && detail.membershipOpen)
        return submit(
          model,
          Action.Invite({ workspaceId: detail.id, email: model.value }),
        );
      if (detail) return { model };
      const value = Schema.decodeUnknownOption(CreateWorkspace)({
        name: model.value,
      });
      if (Option.isNone(value))
        return { model: { ...model, error: "Enter a workspace name." } };
      return submit(model, Action.Create(value.value));
    },
    SubmittedAdd: () => {
      if (
        model.request ||
        model.removing ||
        detail?.role !== "owner" ||
        !detail.membershipOpen
      )
        return { model };
      if (
        Option.isNone(
          Schema.decodeUnknownOption(AddWorkspaceMember)({
            email: model.value,
          }),
        )
      )
        return {
          model: {
            ...model,
            error: null,
            status: null,
            memberEmailError: {
              error: "Enter a valid email address.",
              suggestAccountInvitation: false,
            },
          },
          commands: [focusInvite()],
        };
      return submit(
        model,
        Action.Add({ workspaceId: detail.id, email: model.value }),
      );
    },
    GotNameMessage: ({ workspaceId, message }) =>
      editName(model, workspaceId, message),
    Accepted: ({ invitationId }) =>
      model.request ||
      !model.data ||
      !("workspaces" in model.data) ||
      !model.data.invitations.some(({ id }) => id === invitationId)
        ? { model }
        : submit(model, Action.Accept({ invitationId })),
    RequestedRemove: ({ accountId }) => {
      if (model.request || model.removing || detail?.role !== "owner")
        return { model };
      const member = detail.members.find(
        (entry) => entry.role === "member" && entry.accountId === accountId,
      );
      return member
        ? {
            model: {
              ...model,
              removing: member,
              removeDialogOpen: true,
              error: null,
              status: null,
            },
          }
        : { model };
    },
    RequestedLeave: () =>
      model.request || detail?.role !== "member"
        ? { model }
        : {
            model: {
              ...model,
              removing: null,
              removeDialogOpen: true,
              error: null,
              status: null,
            },
          },
    ConfirmedRemove: () => {
      if (model.request || !model.removeDialogOpen || !detail) return { model };
      if (detail.role === "member")
        return submit(model, Action.Leave({ workspaceId: detail.id }));
      return model.removing
        ? submit(
            model,
            Action.Remove({
              workspaceId: detail.id,
              accountId: model.removing.accountId,
            }),
          )
        : { model };
    },
    DismissedRemoveDialog: () => ({
      model: model.request ? model : { ...model, removeDialogOpen: false },
    }),
    ClosedRemoveDialog: () =>
      model.removeDialogOpen || !model.removing
        ? { model }
        : {
            model: {
              ...model,
              removing: null,
              error: model.status ? model.error : null,
            },
            ...(model.status === statusFor.Remove
              ? { commands: [focusInvite()] }
              : {}),
          },
    Loaded: ({ data }) =>
      model.refreshNames
        ? reload({ ...model, request: null })
        : {
            model: {
              ...model,
              data,
              request: null,
              names:
                "role" in data && data.role === "member"
                  ? markAccessRemoved(model)
                  : model.names,
            },
          },
    SignedOut: () => ({ model, outMessage: { _tag: "SignedOut" } }),
    Failed: ({ error, loading, accessRemoved }) => ({
      model: {
        ...model,
        data: loading ? null : model.data,
        names: accessRemoved ? markAccessRemoved(model) : model.names,
        error,
        request: null,
      },
    }),
    MemberEmailFailed: ({ email, error, suggestAccountInvitation }) => ({
      model: {
        ...model,
        memberEmailError:
          model.value === email ? { error, suggestAccountInvitation } : null,
        request: null,
      },
    }),
    Saved: ({ action }) => {
      const next: Model = {
        ...model,
        request: null,
        value:
          action._tag === "Create" ||
          action._tag === "Invite" ||
          action._tag === "Add"
            ? ""
            : model.value,
        status: statusFor[action._tag],
      };
      if (action._tag === "Leave")
        return { model: { ...next, data: null, removeDialogOpen: false } };
      return reload({
        ...next,
        removeDialogOpen:
          action._tag === "Remove" ? false : next.removeDialogOpen,
      });
    },
    Focused: () => ({ model }),
  });
};

const memberEmailErrorId = "workspace-member-email-error";

const form = (
  model: Model,
  h: HtmlBuilder<Message>,
  membership?: { canInviteAccounts: boolean },
) => {
  const emailError = membership ? model.memberEmailError : null;
  const submitButton = button(
    {
      type: "submit",
      disabled: model.request !== null,
      focusableWhenDisabled: true,
      children: [membership ? "Send invitation" : "Create workspace"],
    },
    h,
  );
  return h.form(
    [
      h.Class(
        membership
          ? "settings-workspace-form settings-workspace-member-form"
          : "settings-workspace-form",
      ),
      h.OnSubmit(Message.Submitted()),
    ],
    [
      field(
        membership ? "Sign-in email" : "Workspace name",
        input(
          [
            h.Id(membership ? "workspace-invite-email" : "workspace-name"),
            h.Type(membership ? "email" : "text"),
            h.Autocomplete("off"),
            h.Maxlength(membership ? 320 : workspaceNameLimit),
            h.Required(true),
            h.Readonly(model.request !== null),
            h.Value(model.value),
            h.OnInput((value) => Message.Changed({ value })),
            ...(emailError
              ? [h.AriaInvalid(true), h.AriaDescribedBy(memberEmailErrorId)]
              : []),
          ],
          h,
        ),
        h,
      ),
      membership
        ? h.div(
            [h.Class("settings-workspace-actions")],
            [
              submitButton,
              button(
                {
                  variant: "outline",
                  disabled: model.request !== null,
                  focusableWhenDisabled: true,
                  onClick: Message.SubmittedAdd(),
                  children: ["Add member"],
                },
                h,
              ),
            ],
          )
        : submitButton,
      membership && emailError
        ? alert(
            {
              message:
                emailError.suggestAccountInvitation &&
                !membership.canInviteAccounts
                  ? `${emailError.error} Ask the instance owner to send an account invitation.`
                  : emailError.error,
              severity: "error",
              announcement: "alert",
              messageId: memberEmailErrorId,
              action:
                emailError.suggestAccountInvitation &&
                membership.canInviteAccounts
                  ? h.a(
                      [h.Href(settingsSectionPath("invitations"))],
                      ["Open account invitations"],
                    )
                  : undefined,
            },
            h,
          )
        : h.empty,
    ],
  );
};

const workspaceLink = (
  { id, name }: (typeof WorkspaceList.Type.workspaces)[number],
  h: HtmlBuilder<Message>,
) =>
  item(
    {
      key: id,
      title: name,
      href: workspaceSettingsPath(id),
      variant: "outline",
    },
    h,
  );

const workspaceListView = (
  data: typeof WorkspaceList.Type,
  model: Model,
  h: HtmlBuilder<Message>,
) => {
  const owned = data.workspaces.filter(({ role }) => role === "owner");
  const joined = data.workspaces.filter(({ role }) => role === "member");
  return [
    h.p(
      [],
      [
        "Workspaces currently manage membership only. Your personal data stays private.",
      ],
    ),
    ...(data.initialWorkspace
      ? [
          h.section(
            [h.Class("settings-section")],
            [
              h.h2([], ["Initial workspace"]),
              itemGroup([workspaceLink(data.initialWorkspace, h)], h),
              h.p(
                [],
                [
                  "Invitations and new members are unavailable for your initial workspace.",
                ],
              ),
            ],
          ),
        ]
      : []),
    h.section(
      [h.Class("settings-section")],
      [
        h.h2([], ["Owned workspaces"]),
        owned.length
          ? itemGroup(
              owned.map((entry) => workspaceLink(entry, h)),
              h,
            )
          : h.p([], ["You haven’t created any other workspaces."]),
        form(model, h),
      ],
    ),
    h.section(
      [h.Class("settings-section")],
      [
        h.h2([], ["Joined workspaces"]),
        joined.length
          ? itemGroup(
              joined.map((entry) => workspaceLink(entry, h)),
              h,
            )
          : h.p([], ["You haven’t joined any other workspaces."]),
      ],
    ),
    h.section(
      [h.Class("settings-section")],
      [
        h.h2([], ["Pending invitations"]),
        data.invitations.length
          ? itemGroup(
              data.invitations.map(({ id, name }) =>
                item(
                  {
                    key: id,
                    title: name,
                    variant: "outline",
                    action: button(
                      {
                        size: "sm",
                        ariaLabel: `Accept invitation to ${name}`,
                        disabled: model.request !== null,
                        onClick: Message.Accepted({ invitationId: id }),
                        children: ["Accept"],
                      },
                      h,
                    ),
                  },
                  h,
                ),
              ),
              h,
            )
          : h.p([], ["You have no pending workspace invitations."]),
      ],
    ),
  ];
};

const removeDialogId = "remove-workspace-member";
const leaveButtonId = "leave-workspace";
const removeMemberButtonId = (accountId: string) =>
  `remove-member-${accountId}`;

const removeDialog = (
  model: Model,
  leaving: boolean,
  h: HtmlBuilder<Message>,
) =>
  alertDialog(
    {
      id: removeDialogId,
      ...(leaving
        ? { triggerId: leaveButtonId }
        : model.removing
          ? { triggerId: removeMemberButtonId(model.removing.accountId) }
          : {}),
      open: model.removeDialogOpen,
      title: leaving ? "Leave this workspace?" : "Remove workspace member?",
      description: leaving
        ? "You’ll lose access to this workspace."
        : `${model.removing?.email ?? "This member"} will lose their membership in this workspace.`,
      confirmLabel: leaving ? "Leave workspace" : "Remove member",
      pendingLabel: leaving ? "Leaving…" : "Removing…",
      pending: model.request !== null,
      disabled: false,
      error: model.error,
      onConfirm: Message.ConfirmedRemove,
      onDismiss: Message.DismissedRemoveDialog,
      onClosed: Message.ClosedRemoveDialog,
    },
    h,
  );

const nameEditor = (
  model: Model,
  id: string,
  name: string,
  readOnly: boolean,
  h: HtmlBuilder<Message>,
) =>
  nameView(
    Name.workspace(id),
    {
      id: "workspace-rename-name",
      label: "Workspace name",
      name,
      draft: model.names[id] ?? null,
      readOnly,
    },
    h,
    toNameMessage(id),
  );

const workspaceDetailView = (
  data: typeof WorkspaceDetail.Type,
  model: Model,
  canInviteAccounts: boolean,
  h: HtmlBuilder<Message>,
) => [
  h.section(
    [h.Class("settings-section")],
    [
      h.p(
        [],
        [
          !data.membershipOpen
            ? "This is your initial workspace. Invitations and new members are unavailable."
            : data.role === "owner"
              ? "You own this workspace. Membership applies to the roster only. Personal data stays private."
              : "You’re a member of this workspace. Your personal data stays private.",
        ],
      ),
      nameEditor(model, data.id, data.name, data.role !== "owner", h),
      ...(data.role === "member"
        ? [
            button(
              {
                variant: "outline",
                dialogId: removeDialogId,
                attributes: [h.Id(leaveButtonId)],
                disabled: model.request !== null,
                children: ["Leave workspace"],
                onClick: Message.RequestedLeave(),
              },
              h,
            ),
            removeDialog(model, true, h),
          ]
        : []),
    ],
  ),
  ...(data.role === "owner" && data.membershipOpen
    ? [
        h.section(
          [h.Class("settings-section")],
          [
            h.h2([], ["Add or invite a member"]),
            form(model, h, { canInviteAccounts }),
          ],
        ),
        h.section(
          [h.Class("settings-section")],
          [
            h.h2([], ["Members"]),
            itemGroup(
              data.members.map(({ accountId, email, role }) =>
                item(
                  {
                    key: accountId,
                    title: email ?? "Email unavailable",
                    description: h.span(
                      [],
                      [role === "owner" ? "Owner" : "Member"],
                    ),
                    variant: "outline",
                    action:
                      role === "member"
                        ? button(
                            {
                              variant: "outline",
                              size: "sm",
                              ariaLabel: `Remove ${email ?? "member"}`,
                              dialogId: removeDialogId,
                              attributes: [
                                h.Id(removeMemberButtonId(accountId)),
                                h.AriaExpanded(
                                  model.removeDialogOpen &&
                                    model.removing?.accountId === accountId,
                                ),
                              ],
                              disabled: model.request !== null,
                              onClick: Message.RequestedRemove({ accountId }),
                              children: ["Remove"],
                            },
                            h,
                          )
                        : undefined,
                  },
                  h,
                ),
              ),
              h,
            ),
          ],
        ),
        h.section(
          [h.Class("settings-section")],
          [
            h.h2([], ["Pending invitations"]),
            data.invitations.length
              ? itemGroup(
                  data.invitations.map(({ id, email }) =>
                    item(
                      {
                        key: id,
                        title: email ?? "Email unavailable",
                        variant: "outline",
                      },
                      h,
                    ),
                  ),
                  h,
                )
              : h.p([], ["No pending invitations."]),
          ],
        ),
        removeDialog(model, false, h),
      ]
    : []),
];

export const view = Submodel.defineView<
  Model,
  Message,
  { canInviteAccounts: boolean }
>((model, { canInviteAccounts }, h) =>
  h.div(
    [h.Class("settings-workspaces")],
    [
      ...(model.workspaceId
        ? [
            h.div(
              [],
              [
                h.a(
                  [h.Href(settingsSectionPath("workspaces"))],
                  ["All workspaces"],
                ),
              ],
            ),
          ]
        : []),
      alert(
        { message: model.status, severity: "success", announcement: "status" },
        h,
      ),
      alert(
        {
          message: model.removing ? null : model.error,
          severity: "error",
          announcement: "alert",
          action: !model.data
            ? button(
                {
                  variant: "outline",
                  onClick: Message.Requested({
                    workspaceId: model.workspaceId,
                  }),
                  children: ["Try again"],
                },
                h,
              )
            : undefined,
        },
        h,
      ),
      ...(model.data
        ? "workspaces" in model.data
          ? workspaceListView(model.data, model, h)
          : workspaceDetailView(model.data, model, canInviteAccounts, h)
        : model.request
          ? [
              h.div(
                [h.Class("settings-loading")],
                [spinner("Loading workspaces", h)],
              ),
            ]
          : model.workspaceId && model.names[model.workspaceId]
            ? [
                nameEditor(
                  model,
                  model.workspaceId,
                  model.names[model.workspaceId]?.value ?? "",
                  true,
                  h,
                ),
              ]
            : []),
    ],
  ),
);
