import {
  alert,
  button,
  checkbox,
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
import { recheckItemAccess } from "./item-replica.ts";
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
  InitialWorkspaceSharingConsent,
  initialWorkspaceSharingApi,
  leaveWorkspaceApi,
  TransferWorkspace,
  transferWorkspaceApi,
  workspaceApi,
  WorkspaceDetail,
  WorkspaceId,
  workspaceInvitationsApi,
  workspaceInvitationApi,
  workspaceInviteRecipientUnavailable,
  WorkspaceList,
  workspaceMemberApi,
  workspaceMembersApi,
  workspaceNameLimit,
  workspacesApi,
} from "./workspaces-contract.ts";

const Action = defineMessageUnion({
  Create: { name: Schema.String },
  EnableSharing: { workspaceId: WorkspaceId, name: Schema.String },
  Invite: { workspaceId: WorkspaceId, email: Schema.String },
  Add: { workspaceId: WorkspaceId, email: Schema.String },
  CancelInvite: { workspaceId: WorkspaceId, invitationId: WorkspaceId },
  Accept: { invitationId: WorkspaceId, sharesContent: Schema.Boolean },
  Remove: { workspaceId: WorkspaceId, accountId: Schema.String },
  Leave: { workspaceId: WorkspaceId },
  Transfer: { workspaceId: WorkspaceId, ...TransferWorkspace.fields },
});
type Action = typeof Action.Type;

const ViewData = Schema.Union([WorkspaceList, WorkspaceDetail]);
const Resource = Schema.NullOr(WorkspaceId);
const Member = WorkspaceDetail.fields.members.value;
const Confirmation = defineMessageUnion({
  Remove: { member: Member },
  Leave: { workspaceName: Schema.String },
  Transfer: { workspaceName: Schema.String, ...TransferWorkspace.fields },
});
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
  confirmSharedContent: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  memberEmailError: Schema.NullOr(MemberEmailError),
  names: Schema.Record(Schema.String, Name.Draft),
  refreshPending: Schema.Boolean,
  status: Schema.NullOr(Schema.String),
  confirmation: Schema.NullOr(Confirmation),
  membershipDialogOpen: Schema.Boolean,
});
type Model = typeof Model.Type;

export function invitationLabel({ data }: Model) {
  const count = data && "workspaces" in data ? data.invitations.length : 0;
  return count
    ? `${count} workspace invitation${count === 1 ? "" : "s"}`
    : undefined;
}

export const initial: Model = {
  accountId: null,
  workspaceId: null,
  data: null,
  request: null,
  value: "",
  confirmSharedContent: false,
  error: null,
  memberEmailError: null,
  names: {},
  refreshPending: false,
  status: null,
  confirmation: null,
  membershipDialogOpen: false,
};

export const Message = defineMessageUnion({
  Requested: { workspaceId: Resource },
  Refreshed: {},
  Left: {},
  Changed: { value: Schema.String },
  ConfirmedContentSharing: { confirmed: Schema.Boolean },
  Submitted: {},
  SubmittedAdd: {},
  GotNameMessage: { workspaceId: WorkspaceId, message: Name.Message },
  CanceledInvite: { invitationId: WorkspaceId },
  Accepted: { invitationId: WorkspaceId },
  RequestedRemove: { accountId: Schema.String },
  RequestedLeave: {},
  RequestedTransfer: { accountId: Schema.String },
  ConfirmedMembershipAction: {},
  DismissedMembershipDialog: {},
  ClosedMembershipDialog: {},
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
        EnableSharing: ({ workspaceId, name }) => [
          initialWorkspaceSharingApi(workspaceId),
          "POST",
          { name, confirmPrivateCapture: true },
        ],
        Invite: ({ workspaceId, email }) => [
          workspaceInvitationsApi(workspaceId),
          "POST",
          { email, confirmSharedContent: true },
        ],
        Add: ({ workspaceId, email }) => [
          workspaceMembersApi(workspaceId),
          "POST",
          { email, confirmSharedContent: true },
        ],
        CancelInvite: ({ workspaceId, invitationId }) => [
          workspaceInvitationApi(workspaceId, invitationId),
          "DELETE",
        ],
        Accept: ({ invitationId, sharesContent }) => [
          acceptWorkspaceInvitationApi(invitationId),
          "POST",
          sharesContent ? { confirmSharedContent: true } : {},
        ],
        Remove: ({ workspaceId, accountId }) => [
          workspaceMemberApi(workspaceId, accountId),
          "DELETE",
        ],
        Leave: ({ workspaceId }) => [leaveWorkspaceApi(workspaceId), "DELETE"],
        Transfer: ({ workspaceId, accountId, email, revision }) => [
          transferWorkspaceApi(workspaceId),
          "POST",
          { accountId, email, revision, confirmSharedContent: true },
        ],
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
      if (response.ok) {
        if (action._tag === "Transfer" || action._tag === "Leave")
          recheckItemAccess(accountId, action.workspaceId);
        return Message.Saved({ request, action });
      }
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

const focusWorkspaces = Command.define("FocusAllWorkspaces", {
  messages: [Message.Focused],
  execute: focus("#all-workspaces", { preventScroll: true }).pipe(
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
    model: {
      ...model,
      workspaceId,
      request,
      error: null,
      refreshPending: false,
    },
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
  EnableSharing: "Shared area created. You can now invite or add members.",
  Invite: "Invitation sent.",
  Add: "Member added.",
  CancelInvite: "Invitation canceled.",
  Accept: "Invitation accepted.",
  Remove: "Member removed.",
  Leave: "You left the workspace.",
  Transfer: "Ownership transferred. You’re now a member.",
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
    next = { ...next, refreshPending: model.request !== null };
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
    Left: () =>
      reload({ ...initial, accountId: model.accountId, names: model.names }),
    Requested: ({ workspaceId }) =>
      workspaceId !== model.workspaceId
        ? reload(
            { ...initial, names: model.names, accountId: model.accountId },
            workspaceId,
          )
        : model.request
          ? { model }
          : reload(model),
    Refreshed: () =>
      model.status === statusFor.Leave
        ? { model }
        : model.request
          ? { model: { ...model, refreshPending: true } }
          : reload(model),
    Changed: ({ value }) => ({
      model: {
        ...model,
        value,
        confirmSharedContent: false,
        error: null,
        memberEmailError: null,
        status: null,
      },
    }),
    ConfirmedContentSharing: ({ confirmed }) => ({
      model: { ...model, confirmSharedContent: confirmed },
    }),
    Submitted: () => {
      if (model.request || !model.data || model.membershipDialogOpen)
        return { model };
      if (
        detail?.role === "owner" &&
        !detail.membershipOpen &&
        !detail.sharedArea
      ) {
        if (!model.confirmSharedContent) return { model };
        const consent = Schema.decodeUnknownOption(InitialWorkspaceSharingConsent)(
          { name: model.value, confirmPrivateCapture: true },
        );
        return Option.isSome(consent)
          ? submit(
              model,
              Action.EnableSharing({ workspaceId: detail.id, name: consent.value.name }),
            )
          : { model: { ...model, error: "Enter a name for the shared area." } };
      }
      if (
        detail?.role === "owner" &&
        detail.membershipOpen &&
        model.confirmSharedContent
      )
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
        model.membershipDialogOpen ||
        detail?.role !== "owner" ||
        !detail.membershipOpen ||
        !model.confirmSharedContent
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
    CanceledInvite: ({ invitationId }) =>
      model.request ||
      detail?.role !== "owner" ||
      !detail.invitations.some((row) => row.id === invitationId)
        ? { model }
        : submit(
            model,
            Action.CancelInvite({ workspaceId: detail.id, invitationId }),
          ),
    Accepted: ({ invitationId }) => {
      if (model.request || !model.data || !("workspaces" in model.data))
        return { model };
      const invitation = model.data.invitations.find(
        ({ id }) => id === invitationId,
      );
      return invitation
        ? submit(
            model,
            Action.Accept({
              invitationId,
              sharesContent: invitation.sharesContent === true,
            }),
          )
        : { model };
    },
    RequestedRemove: ({ accountId }) => {
      if (
        model.request ||
        model.membershipDialogOpen ||
        detail?.role !== "owner"
      )
        return { model };
      const member = detail.members.find(
        (entry) => entry.role === "member" && entry.accountId === accountId,
      );
      return member
        ? {
            model: {
              ...model,
              confirmation: Confirmation.Remove({ member }),
              membershipDialogOpen: true,
              error: null,
              status: null,
            },
          }
        : { model };
    },
    RequestedTransfer: ({ accountId }) => {
      if (
        model.request ||
        model.membershipDialogOpen ||
        detail?.role !== "owner" ||
        !detail.membershipOpen ||
        detail.initialWorkspaceArea
      )
        return { model };
      const recipient = detail.members.find(
        (member) =>
          member.role === "member" &&
          member.active &&
          member.accountId === accountId,
      );
      if (!recipient?.email) return { model };
      return {
        model: {
          ...model,
          confirmation: Confirmation.Transfer({
            accountId,
            email: recipient.email,
            workspaceName: detail.name,
            revision: detail.revision,
          }),
          membershipDialogOpen: true,
          status: null,
          error: null,
        },
      };
    },
    RequestedLeave: () =>
      model.request || model.membershipDialogOpen || detail?.role !== "member"
        ? { model }
        : {
            model: {
              ...model,
              confirmation: Confirmation.Leave({ workspaceName: detail.name }),
              membershipDialogOpen: true,
              error: null,
              status: null,
            },
          },
    ConfirmedMembershipAction: () => {
      if (
        model.request ||
        !model.membershipDialogOpen ||
        !detail ||
        !model.confirmation
      )
        return { model };
      const workspaceId = detail.id;
      return Confirmation.match<Result>(model.confirmation, {
        Leave: () => submit(model, Action.Leave({ workspaceId })),
        Remove: ({ member }) =>
          submit(
            model,
            Action.Remove({ workspaceId, accountId: member.accountId }),
          ),
        Transfer: ({ accountId, email, revision }) =>
          submit(
            model,
            Action.Transfer({ workspaceId, accountId, email, revision }),
          ),
      });
    },
    DismissedMembershipDialog: () => ({
      model: model.request ? model : { ...model, membershipDialogOpen: false },
    }),
    ClosedMembershipDialog: () =>
      model.membershipDialogOpen || !model.confirmation
        ? { model }
        : {
            model: {
              ...model,
              confirmation: null,
              error: model.status ? model.error : null,
            },
            ...(model.status === statusFor.Remove
              ? { commands: [focusInvite()] }
              : model.status === statusFor.Transfer ||
                  model.status === statusFor.Leave
                ? { commands: [focusWorkspaces()] }
                : {}),
          },
    Loaded: ({ data }) =>
      model.refreshPending
        ? reload({ ...model, request: null })
        : {
            model: {
              ...model,
              data,
              request: null,
              ...(model.membershipDialogOpen &&
              model.confirmation &&
              "role" in data &&
              data.role !==
                (model.confirmation._tag === "Leave" ? "member" : "owner")
                ? { confirmation: null, membershipDialogOpen: false }
                : {}),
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
        ...(loading ? { confirmation: null, membershipDialogOpen: false } : {}),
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
          action._tag === "EnableSharing" ||
          action._tag === "Invite" ||
          action._tag === "Add"
            ? ""
            : model.value,
        status: statusFor[action._tag],
        confirmSharedContent: false,
      };
      if (action._tag === "Leave")
        return { model: { ...next, data: null, membershipDialogOpen: false } };
      if (action._tag === "Transfer" && detail)
        return reload({
          ...next,
          names: markAccessRemoved(model),
          membershipDialogOpen: false,
          data: { ...detail, role: "member", members: [], invitations: [] },
        });
      return reload({
        ...next,
        membershipDialogOpen:
          action._tag === "Remove" ? false : next.membershipDialogOpen,
      });
    },
    Focused: () => ({ model }),
  });
};

const memberEmailErrorId = "workspace-member-email-error";

const form = (
  model: Model,
  h: HtmlBuilder<Message>,
  purpose?: "sharing" | { canInviteAccounts: boolean },
) => {
  const sharing = purpose === "sharing";
  const membership = sharing ? undefined : purpose;
  const emailError = membership ? model.memberEmailError : null;
  const submitButton = button(
    {
      type: "submit",
      disabled:
        model.request !== null || (!!purpose && !model.confirmSharedContent),
      focusableWhenDisabled: true,
      children: [
        membership ? "Send invitation" : sharing ? "Create shared area" : "Create workspace",
      ],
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
        membership ? "Sign-in email" : sharing ? "Shared area name" : "Workspace name",
        input(
          [
            h.Id(
              membership
                ? "workspace-invite-email"
                : sharing
                  ? "workspace-shared-area-name"
                  : "workspace-name",
            ),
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
      purpose
        ? checkbox(
            {
              id: "workspace-content-consent",
              label: sharing
                ? "I understand that members can view and edit content created in the shared area. My existing items and default captures stay private."
                : "Allow this person to view and edit existing and future workspace content",
              checked: model.confirmSharedContent,
              disabled: model.request !== null,
              onToggle: (confirmed) =>
                Message.ConfirmedContentSharing({ confirmed }),
            },
            h,
          )
        : h.empty,
      membership
        ? h.div(
            [h.Class("settings-workspace-actions")],
            [
              submitButton,
              button(
                {
                  variant: "outline",
                  disabled:
                    model.request !== null || !model.confirmSharedContent,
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
    h.p([], ["Create an empty workspace to start a new collaboration."]),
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
                  "Your initial workspace is private. Open it to set up a shared area.",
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
          ? h.div(
              [],
              [
                itemGroup(
                  data.invitations.map(({ id, name, sharesContent }) =>
                    item(
                      {
                        key: id,
                        title: name,
                        description: h.span(
                          [],
                          [
                            sharesContent
                              ? "Joining lets you view and edit existing and future workspace content."
                              : "This invitation is for membership only. It does not grant access to workspace items.",
                          ],
                        ),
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
                ),
              ],
            )
          : h.p([], ["You have no pending workspace invitations."]),
      ],
    ),
  ];
};

const membershipDialogId = "workspace-membership-confirmation";
const leaveButtonId = "leave-workspace";
const removeMemberButtonId = (accountId: string) =>
  `remove-member-${accountId}`;
const transferButtonId = (accountId: string) =>
  `transfer-ownership-${accountId}`;

const membershipDialog = (model: Model, h: HtmlBuilder<Message>) => {
  const confirmation = model.confirmation;
  if (!confirmation) return [];
  const content = Confirmation.match(confirmation, {
    Leave: ({ workspaceName }) => ({
      triggerId: leaveButtonId,
      title: "Leave this workspace?",
      description: `You’ll lose access to ${workspaceName}. Its records and attachments will stay in the workspace.`,
      confirmLabel: "Leave workspace",
      pendingLabel: "Leaving…",
    }),
    Remove: ({ member }) => ({
      triggerId: removeMemberButtonId(member.accountId),
      title: "Remove workspace member?",
      description: `${member.email ?? "This member"} will lose their membership in this workspace.`,
      confirmLabel: "Remove member",
      pendingLabel: "Removing…",
    }),
    Transfer: ({ accountId, email, workspaceName }) => ({
      triggerId: transferButtonId(accountId),
      title: "Transfer workspace ownership?",
      description: `${email} will become the owner of ${workspaceName} and gain access to its existing content. You’ll stay a member and lose ownership controls.`,
      confirmLabel: "Transfer ownership",
      pendingLabel: "Transferring…",
    }),
  });
  return [
    alertDialog(
      {
        ...content,
        id: membershipDialogId,
        open: model.membershipDialogOpen,
        pending: model.request !== null,
        disabled: false,
        error: model.error,
        onConfirm: Message.ConfirmedMembershipAction,
        onDismiss: Message.DismissedMembershipDialog,
        onClosed: Message.ClosedMembershipDialog,
      },
      h,
    ),
  ];
};

const memberActions = (
  model: Model,
  member: typeof Member.Type,
  canTransfer: boolean,
  h: HtmlBuilder<Message>,
) => {
  const { accountId, email, active } = member;
  const confirmation = model.confirmation;
  return h.div(
    [h.Class("settings-workspace-actions settings-workspace-roster-actions")],
    [
      ...(canTransfer && active && email
        ? [
            button(
              {
                variant: "outline",
                size: "sm",
                ariaLabel: `Transfer ownership to ${email}`,
                dialogId: membershipDialogId,
                attributes: [
                  h.Id(transferButtonId(accountId)),
                  h.AriaExpanded(
                    model.membershipDialogOpen &&
                      confirmation?._tag === "Transfer" &&
                      confirmation.accountId === accountId,
                  ),
                ],
                disabled: model.request !== null,
                onClick: Message.RequestedTransfer({ accountId }),
                children: ["Transfer ownership"],
              },
              h,
            ),
          ]
        : []),
      button(
        {
          variant: "outline",
          size: "sm",
          ariaLabel: `Remove ${email ?? "member"}`,
          dialogId: membershipDialogId,
          attributes: [
            h.Id(removeMemberButtonId(accountId)),
            h.AriaExpanded(
              model.membershipDialogOpen &&
                confirmation?._tag === "Remove" &&
                confirmation.member.accountId === accountId,
            ),
          ],
          disabled: model.request !== null,
          onClick: Message.RequestedRemove({ accountId }),
          children: ["Remove"],
        },
        h,
      ),
    ],
  );
};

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
            ? "This is the private area of your initial workspace."
            : data.initialWorkspaceArea
              ? "This is the shared area of an initial workspace."
              : data.role === "owner"
                ? "You own this workspace. Transfer ownership to an active member before leaving."
                : "You’re a member of this workspace.",
        ],
      ),
      nameEditor(model, data.id, data.name, data.role !== "owner", h),
      ...(data.role === "member"
        ? [
            button(
              {
                variant: "outline",
                dialogId: membershipDialogId,
                attributes: [h.Id(leaveButtonId)],
                disabled: model.request !== null,
                children: ["Leave workspace"],
                onClick: Message.RequestedLeave(),
              },
              h,
            ),
          ]
        : []),
    ],
  ),
  ...(!data.membershipOpen && data.role === "owner"
    ? [
        h.section(
          [h.Class("settings-section")],
          [
            h.h2([], ["Shared area"]),
            data.sharedArea
              ? itemGroup([workspaceLink(data.sharedArea, h)], h)
              : h.p([], [
                  "The shared area starts empty and only you can access it. You can review each recipient before sending an invitation or adding them directly.",
                ]),
            h.p([], [
              data.privateItemCount === undefined
                ? "Existing items stay in your private area."
                : `Your ${data.privateItemCount} existing workspace ${data.privateItemCount === 1 ? "item stays" : "items stay"} in the private area.`,
              " Contacts, Mail, Calendar, Chat and Vault keep their current access rules.",
            ]),
            h.p([], [
              "Default captures, including from the extension, CLI and older clients, go to your private area. Choose the shared area when you want to create something there.",
            ]),
            ...(data.sharedArea ? [] : [form(model, h, "sharing")]),
          ],
        ),
      ]
    : []),
  ...(data.role === "owner" && data.membershipOpen
    ? [
        h.section(
          [h.Class("settings-section")],
          [
            h.h2([], ["Add or invite a member"]),
            h.p(
              [],
              [
                "An invitation requires acceptance in Settings. Adding a member gives them immediate access without asking them to accept.",
              ],
            ),
            form(model, h, { canInviteAccounts }),
          ],
        ),
        h.section(
          [h.Class("settings-section")],
          [
            h.h2([], ["Members"]),
            itemGroup(
              data.members.map((member) =>
                item(
                  {
                    key: member.accountId,
                    title: member.email ?? "Email unavailable",
                    description: h.span(
                      [],
                      [
                        member.role === "owner"
                          ? "Owner"
                          : member.active === false
                            ? "Disabled member"
                            : "Member",
                      ],
                    ),
                    variant: "outline",
                    action:
                      member.role === "member"
                        ? memberActions(model, member, !data.initialWorkspaceArea, h)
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
                        action: button(
                          {
                            variant: "outline",
                            size: "sm",
                            disabled: model.request !== null,
                            ariaLabel: `Cancel invitation to ${email ?? "this account"}`,
                            children: ["Cancel invitation"],
                            onClick: Message.CanceledInvite({
                              invitationId: id,
                            }),
                          },
                          h,
                        ),
                      },
                      h,
                    ),
                  ),
                  h,
                )
              : h.p([], ["No pending invitations."]),
          ],
        ),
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
                  [
                    h.Id("all-workspaces"),
                    h.Href(settingsSectionPath("workspaces")),
                  ],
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
          message: model.membershipDialogOpen ? null : model.error,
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
      ...membershipDialog(model, h),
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
