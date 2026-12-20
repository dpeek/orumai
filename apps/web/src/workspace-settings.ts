import {
  alert,
  AlertDialog,
  buttonElement as button,
  Checkbox,
  field,
  inputClassName,
  item,
  itemGroup,
  spinner,
} from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import { Command, type Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { recheckItemAccess } from "./item-replica.ts";
import * as Name from "./settings-name.ts";
import { effectView as nameView } from "./settings-name-view.ts";
import {
  settingsSectionPath,
  workspaceSettingsOverviewPath,
  workspaceSettingsPath,
} from "./settings-route.ts";
import {
  changeWorkspaceSettings,
  loadWorkspaceDetail,
} from "./workspace-settings-client.ts";
import {
  AddWorkspaceMember,
  InitialWorkspaceSharingConsent,
  initialWorkspaceSharingApi,
  leaveWorkspaceApi,
  TransferWorkspace,
  transferWorkspaceApi,
  Workspace,
  WorkspaceDetail,
  WorkspaceId,
  workspaceInvitationsApi,
  workspaceInvitationApi,
  workspaceInviteRecipientUnavailable,
  workspaceMemberApi,
  workspaceMembersApi,
  workspaceNameLimit,
} from "./workspaces-contract.ts";

const Action = UiSchema.TaggedEnum({
  EnableSharing: { workspaceId: WorkspaceId, name: Schema.String },
  Invite: { workspaceId: WorkspaceId, email: Schema.String },
  Add: { workspaceId: WorkspaceId, email: Schema.String },
  CancelInvite: { workspaceId: WorkspaceId, invitationId: WorkspaceId },
  Remove: { workspaceId: WorkspaceId, accountId: Schema.String },
  Leave: { workspaceId: WorkspaceId },
  Transfer: { workspaceId: WorkspaceId, ...TransferWorkspace.fields },
});
type Action = typeof Action.Type;

const Resource = Schema.NullOr(WorkspaceId);
const Member = WorkspaceDetail.fields.members.value;
const Confirmation = UiSchema.TaggedEnum({
  Remove: { member: Member },
  Leave: { workspaceName: Schema.String },
  Transfer: { workspaceName: Schema.String, ...TransferWorkspace.fields },
});
const MemberEmailError = Schema.Struct({
  error: Schema.String,
  suggestAccountInvitation: Schema.Boolean,
});

export const NameDrafts = Schema.Record(Schema.String, Name.Draft);
type NameDrafts = typeof NameDrafts.Type;

export const Props = Schema.Struct({
  accountId: Schema.String,
  workspaceId: Resource,
  revision: Schema.Natural,
  canInviteAccounts: Schema.Boolean,
  initialNames: NameDrafts,
});
export type Props = typeof Props.Type;

export const Events = UiSchema.TaggedEnum({
  SessionExpired: {},
  ListChanged: {},
  DraftsChanged: { names: NameDrafts },
});

const Model = Schema.Struct({
  workspaceId: Resource,
  data: Schema.NullOr(WorkspaceDetail),
  request: Schema.NullOr(WorkspaceId),
  value: Schema.String,
  confirmSharedContent: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  memberEmailError: Schema.NullOr(MemberEmailError),
  names: NameDrafts,
  refreshPending: Schema.Boolean,
  status: Schema.NullOr(Schema.String),
  confirmation: Schema.NullOr(Confirmation),
  membershipDialogOpen: Schema.Boolean,
});
type Model = typeof Model.Type;

const initial: Model = {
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

export const Message = UiSchema.TaggedEnum({
  SourceChanged: {},
  Retried: {},
  Changed: { value: Schema.String },
  ConfirmedContentSharing: { confirmed: Schema.Boolean },
  Submitted: {},
  SubmittedAdd: {},
  GotNameMessage: { workspaceId: WorkspaceId, message: Name.Message },
  CanceledInvite: { invitationId: WorkspaceId },
  RequestedRemove: { accountId: Schema.String },
  RequestedLeave: {},
  RequestedTransfer: { accountId: Schema.String },
  ConfirmedMembershipAction: {},
  DismissedMembershipDialog: {},
  ClosedMembershipDialog: {},
  Loaded: { request: WorkspaceId, data: WorkspaceDetail },
  Saved: { request: WorkspaceId, action: Action },
  Failed: {
    request: WorkspaceId,
    error: Schema.String,
    loading: Schema.Boolean,
    accessRemoved: Schema.optionalKey(Schema.Boolean),
  },
  SessionExpired: {},
  MemberEmailFailed: {
    request: WorkspaceId,
    email: Schema.String,
    ...MemberEmailError.fields,
  },
});
type Message = typeof Message.Type;
type Update = Component.Update<Model, Message, typeof Events.Type, Props>;

export const hasUnsavedChanges = (names: NameDrafts) =>
  Object.entries(names).some(([id, draft]) =>
    Name.hasUnsavedChanges(draft, Name.workspace(id)),
  );

const toNameMessage = (workspaceId: string) => (message: Name.Message) =>
  Message.GotNameMessage({ workspaceId, message });

export const Load = Command.make(
  "LoadWorkspaceDetail",
  {
    args: {
      request: WorkspaceId,
      workspaceId: WorkspaceId,
      accountId: Schema.String,
    },
  },
  ({ request, workspaceId, accountId }) =>
    loadWorkspaceDetail(accountId, workspaceId).pipe(
      Effect.match({
        onSuccess: (data) => Message.Loaded({ request, data }),
        onFailure: ({ status, error }) =>
          status === 401
            ? Message.SessionExpired()
            : Message.Failed({
                request,
                error,
                loading: true,
                accessRemoved: status === 403 || status === 404,
              }),
      }),
    ),
);

export const Save = Command.make(
  "SaveWorkspaceSettings",
  { args: { request: WorkspaceId, action: Action, accountId: Schema.String } },
  ({ request, action, accountId }) => {
    const [url, method, body]: readonly [string, "POST" | "DELETE", object?] =
      Action.match(action, {
        EnableSharing: ({ workspaceId, name }) =>
          [
            initialWorkspaceSharingApi(workspaceId),
            "POST",
            { name, confirmPrivateCapture: true },
          ] as const,
        Invite: ({ workspaceId, email }) =>
          [
            workspaceInvitationsApi(workspaceId),
            "POST",
            { email, confirmSharedContent: true },
          ] as const,
        Add: ({ workspaceId, email }) =>
          [
            workspaceMembersApi(workspaceId),
            "POST",
            { email, confirmSharedContent: true },
          ] as const,
        CancelInvite: ({ workspaceId, invitationId }) =>
          [
            workspaceInvitationApi(workspaceId, invitationId),
            "DELETE",
          ] as const,
        Remove: ({ workspaceId, accountId }) =>
          [workspaceMemberApi(workspaceId, accountId), "DELETE"] as const,
        Leave: ({ workspaceId }) =>
          [leaveWorkspaceApi(workspaceId), "DELETE"] as const,
        Transfer: ({ workspaceId, accountId, email, revision }) =>
          [
            transferWorkspaceApi(workspaceId),
            "POST",
            { accountId, email, revision, confirmSharedContent: true },
          ] as const,
      });
    return changeWorkspaceSettings(accountId, url, method, body).pipe(
      Effect.match({
        onSuccess: () => {
          if (action._tag === "Transfer" || action._tag === "Leave")
            recheckItemAccess(accountId, action.workspaceId);
          return Message.Saved({ request, action });
        },
        onFailure: ({ status, error, code }) => {
          if (status === 401) return Message.SessionExpired();
          if (action._tag === "Add" || action._tag === "Invite")
            return Message.MemberEmailFailed({
              request,
              email: action.email,
              error,
              suggestAccountInvitation:
                action._tag === "Invite" &&
                status === 404 &&
                code === workspaceInviteRecipientUnavailable,
            });
          return Message.Failed({ request, loading: false, error });
        },
      }),
    );
  },
);

export const SaveName = Command.make(
  "SaveWorkspaceName",
  { args: Name.SaveArgs },
  Name.saveName,
);

const inviteEmail = Html.ref("workspace-invite-email", "input");
const allWorkspaces = Html.ref("all-workspaces", "a");

const focusInvite = Command.asNoop(
  HtmlCommand.Focus.make({
    ref: inviteEmail,
    options: { preventScroll: true },
  }),
);
const focusWorkspaces = Command.asNoop(
  HtmlCommand.Focus.make({
    ref: allWorkspaces,
    options: { preventScroll: true },
  }),
);

const prepareLoad = (model: Model, accountId: string) => {
  if (!model.workspaceId) return { model, commands: [] };
  const request = crypto.randomUUID();
  return {
    model: { ...model, request, error: null, refreshPending: false },
    commands: [
      Load.make({ request, workspaceId: model.workspaceId, accountId }),
    ],
  };
};

const reload = ($: Update, model = $.model) => {
  const load = prepareLoad(model, $.props.accountId);
  return $.set(load.model).run(...load.commands);
};

const refresh = ($: Update) =>
  $.model.status === statusFor.Leave
    ? $.set($.model)
    : $.model.request
      ? $.evolve({ refreshPending: true })
      : reload($);

const submit = ($: Update, action: Action) => {
  const request = crypto.randomUUID();
  return $.evolve({
    request,
    error: null,
    memberEmailError:
      action._tag === "Invite" || action._tag === "Add"
        ? null
        : $.model.memberEmailError,
    status: null,
  }).run(Save.make({ request, action, accountId: $.props.accountId }));
};

const statusFor = {
  EnableSharing: "Shared area created. You can now invite or add members.",
  Invite: "Invitation sent.",
  Add: "Member added.",
  CancelInvite: "Invitation canceled.",
  Remove: "Member removed.",
  Leave: "You left the workspace.",
  Transfer: "Ownership transferred. You’re now a member.",
} satisfies Record<Action["_tag"], string>;

const markAccessRemoved = ({ workspaceId, names }: Model) => {
  const draft = workspaceId ? names[workspaceId] : undefined;
  return workspaceId && draft
    ? { ...names, [workspaceId]: Name.accessRemoved(draft) }
    : names;
};

const editName = ($: Update, workspaceId: string, message: Name.Message) => {
  const { model } = $;
  const detail = model.data?.id === workspaceId ? model.data : null;
  // Only write from an owner view. Completions can arrive after navigation.
  if (
    message._tag !== "Finished" &&
    message._tag !== "UseSavedValue" &&
    detail?.role !== "owner"
  )
    return model;

  const readOnly = detail?.role === "member";
  const current = model.names[workspaceId] ?? null;
  const { draft, save, snapshot, signedOut } = Name.update(
    current,
    message,
    Name.workspace(workspaceId, $.props.accountId),
    detail,
    readOnly,
  );
  if (draft === current && !snapshot) return model;

  const names = { ...model.names };
  if (draft) names[workspaceId] = readOnly ? Name.accessRemoved(draft) : draft;
  else delete names[workspaceId];

  const revision = snapshot?.revision;
  const saved =
    snapshot && typeof revision === "number"
      ? { name: snapshot.name, revision }
      : null;
  let next = $.evolve({
    names,
    ...(saved && model.workspaceId === workspaceId
      ? {
          refreshPending: model.request !== null,
          data: detail ? { ...detail, ...saved } : null,
        }
      : {}),
  }).emit(Events.DraftsChanged({ names }));
  if (save)
    next = next.run(
      SaveName.make(save).pipe(Command.map(toNameMessage(workspaceId))),
    );
  if (signedOut) return next.emit(Events.SessionExpired());
  return saved ? next.emit(Events.ListChanged()) : next;
};

export const WorkspaceSettings = Html.component({
  name: "WorkspaceSettings",
  props: Props,
  model: Model,
  message: Message,
  events: Events,
}).make({
  init: ($) => {
    const { workspaceId, initialNames, accountId } = $.props;
    const load = prepareLoad(
      { ...initial, workspaceId, names: initialNames },
      accountId,
    );
    return $.set(load.model).run(...load.commands);
  },
  onPropsChange: (props, previous) =>
    props.workspaceId !== previous.workspaceId ||
    props.revision !== previous.revision
      ? Message.SourceChanged()
      : undefined,
  update: {
    SourceChanged: ($) =>
      $.props.workspaceId === $.model.workspaceId
        ? refresh($)
        : reload($, {
            ...initial,
            workspaceId: $.props.workspaceId,
            names: $.model.names,
          }),
    Retried: ($) => ($.model.request ? $.model : reload($)),
    Changed: ($, { value }) =>
      $.evolve({
        value,
        confirmSharedContent: false,
        error: null,
        memberEmailError: null,
        status: null,
      }),
    ConfirmedContentSharing: ($, { confirmed }) =>
      $.evolve({ confirmSharedContent: confirmed }),
    Submitted: ($) => {
      const {
        request,
        data,
        membershipDialogOpen,
        confirmSharedContent,
        value,
      } = $.model;
      if (
        request ||
        membershipDialogOpen ||
        data?.role !== "owner" ||
        !confirmSharedContent
      )
        return $.model;
      if (data.membershipOpen)
        return submit($, Action.Invite({ workspaceId: data.id, email: value }));
      if (data.sharedArea) return $.model;
      const consent = Schema.decodeUnknownOption(
        InitialWorkspaceSharingConsent,
      )({
        name: value,
        confirmPrivateCapture: true,
      });
      return Option.isSome(consent)
        ? submit(
            $,
            Action.EnableSharing({
              workspaceId: data.id,
              name: consent.value.name,
            }),
          )
        : $.evolve({ error: "Enter a name for the shared area." });
    },
    SubmittedAdd: ($) => {
      const {
        request,
        data,
        membershipDialogOpen,
        confirmSharedContent,
        value,
      } = $.model;
      if (
        request ||
        membershipDialogOpen ||
        data?.role !== "owner" ||
        !data.membershipOpen ||
        !confirmSharedContent
      )
        return $.model;
      if (
        Option.isNone(
          Schema.decodeUnknownOption(AddWorkspaceMember)({ email: value }),
        )
      )
        return $.evolve({
          error: null,
          status: null,
          memberEmailError: {
            error: "Enter a valid email address.",
            suggestAccountInvitation: false,
          },
        }).run(focusInvite);
      return submit($, Action.Add({ workspaceId: data.id, email: value }));
    },
    GotNameMessage: ($, { workspaceId, message }) =>
      editName($, workspaceId, message),
    CanceledInvite: ($, { invitationId }) => {
      const { data, request, membershipDialogOpen } = $.model;
      return request ||
        membershipDialogOpen ||
        data?.role !== "owner" ||
        !data.invitations.some(({ id }) => id === invitationId)
        ? $.model
        : submit(
            $,
            Action.CancelInvite({ workspaceId: data.id, invitationId }),
          );
    },
    RequestedRemove: ($, { accountId }) => {
      const { request, data, membershipDialogOpen } = $.model;
      if (request || membershipDialogOpen || data?.role !== "owner")
        return $.model;
      const member = data.members.find(
        (entry) => entry.role === "member" && entry.accountId === accountId,
      );
      return member
        ? $.evolve({
            confirmation: Confirmation.Remove({ member }),
            membershipDialogOpen: true,
            error: null,
            status: null,
          })
        : $.model;
    },
    RequestedTransfer: ($, { accountId }) => {
      const { request, data, membershipDialogOpen } = $.model;
      if (
        request ||
        membershipDialogOpen ||
        data?.role !== "owner" ||
        !data.membershipOpen ||
        data.initialWorkspaceArea
      )
        return $.model;
      const recipient = data.members.find(
        (member) =>
          member.role === "member" &&
          member.active &&
          member.accountId === accountId,
      );
      if (!recipient?.email) return $.model;
      return $.evolve({
        confirmation: Confirmation.Transfer({
          accountId,
          email: recipient.email,
          workspaceName: data.name,
          revision: data.revision,
        }),
        membershipDialogOpen: true,
        status: null,
        error: null,
      });
    },
    RequestedLeave: ($) => {
      const { request, data, membershipDialogOpen } = $.model;
      return request || membershipDialogOpen || data?.role !== "member"
        ? $.model
        : $.evolve({
            confirmation: Confirmation.Leave({ workspaceName: data.name }),
            membershipDialogOpen: true,
            error: null,
            status: null,
          });
    },
    ConfirmedMembershipAction: ($) => {
      const { request, data, confirmation, membershipDialogOpen } = $.model;
      if (request || !membershipDialogOpen || !data || !confirmation)
        return $.model;
      const workspaceId = data.id;
      return Confirmation.match(confirmation, {
        Leave: () => submit($, Action.Leave({ workspaceId })),
        Remove: ({ member }) =>
          submit(
            $,
            Action.Remove({ workspaceId, accountId: member.accountId }),
          ),
        Transfer: ({ accountId, email, revision }) =>
          submit(
            $,
            Action.Transfer({ workspaceId, accountId, email, revision }),
          ),
      });
    },
    DismissedMembershipDialog: ($) =>
      $.model.request ? $.model : $.evolve({ membershipDialogOpen: false }),
    ClosedMembershipDialog: ($) => {
      const { membershipDialogOpen, confirmation, error, status } = $.model;
      if (membershipDialogOpen || !confirmation) return $.model;
      const next = $.evolve({
        confirmation: null,
        error: status ? error : null,
      });
      if (status === statusFor.Remove) return next.run(focusInvite);
      if (status === statusFor.Transfer || status === statusFor.Leave)
        return next.run(focusWorkspaces);
      return next;
    },
    Loaded: ($, { request, data }) => {
      const { model } = $;
      if (request !== model.request) return model;
      if (model.refreshPending) return reload($);
      const names =
        data.role === "member" ? markAccessRemoved(model) : model.names;
      const lostPermission =
        model.membershipDialogOpen &&
        model.confirmation &&
        data.role !==
          (model.confirmation._tag === "Leave" ? "member" : "owner");
      const next = $.evolve({
        data,
        request: null,
        names,
        ...(lostPermission
          ? { confirmation: null, membershipDialogOpen: false }
          : {}),
      });
      return names === model.names
        ? next
        : next.emit(Events.DraftsChanged({ names }));
    },
    SessionExpired: ($) => $.emit(Events.SessionExpired()),
    Failed: ($, { request, error, loading, accessRemoved }) => {
      const { model } = $;
      if (request !== model.request) return model;
      const names = accessRemoved ? markAccessRemoved(model) : model.names;
      const next = $.evolve({
        data: loading ? null : model.data,
        names,
        error,
        request: null,
        ...(loading ? { confirmation: null, membershipDialogOpen: false } : {}),
      });
      return names === model.names
        ? next
        : next.emit(Events.DraftsChanged({ names }));
    },
    MemberEmailFailed: (
      $,
      { request, email, error, suggestAccountInvitation },
    ) =>
      request !== $.model.request
        ? $.model
        : $.evolve({
            memberEmailError:
              $.model.value === email
                ? { error, suggestAccountInvitation }
                : null,
            request: null,
          }),
    Saved: ($, { request, action }) => {
      const { model } = $;
      if (request !== model.request) {
        const next =
          model.workspaceId === action.workspaceId ? refresh($) : $.set(model);
        return next.emit(Events.ListChanged());
      }
      const next: Model = {
        ...model,
        request: null,
        value:
          action._tag === "EnableSharing" ||
          action._tag === "Invite" ||
          action._tag === "Add"
            ? ""
            : model.value,
        status: statusFor[action._tag],
        confirmSharedContent: false,
      };
      if (action._tag === "Leave")
        return $.set({
          ...next,
          data: null,
          membershipDialogOpen: false,
          refreshPending: false,
        }).emit(Events.ListChanged());
      if (action._tag === "Transfer" && model.data) {
        const names = markAccessRemoved(model);
        const result = reload($, {
          ...next,
          names,
          membershipDialogOpen: false,
          data: { ...model.data, role: "member", members: [], invitations: [] },
        }).emit(Events.ListChanged());
        return names === model.names
          ? result
          : result.emit(Events.DraftsChanged({ names }));
      }
      return reload($, {
        ...next,
        membershipDialogOpen:
          action._tag === "Remove" ? false : next.membershipDialogOpen,
      }).emit(Events.ListChanged());
    },
  },
  view: (h, model) =>
    model.workspaceId === h.props.workspaceId
      ? detailView(h, model, h.props.canInviteAccounts)
      : h.div,
});

const memberEmailErrorId = "workspace-member-email-error";

const membershipForm = (
  h: Html.H<Message>,
  model: Model,
  sharing: boolean,
  canInviteAccounts = false,
) => {
  const busy = model.request !== null;
  const disabled = busy || !model.confirmSharedContent;
  const emailError = sharing ? null : model.memberEmailError;
  const input = h.input
    .class(inputClassName)
    .attrs({
      type: sharing ? "text" : "email",
      autocomplete: "off",
      maxlength: String(sharing ? workspaceNameLimit : 320),
      required: "",
      readonly: busy ? "" : undefined,
      "data-slot": "input",
      "aria-invalid": emailError ? "true" : undefined,
      "aria-describedby": emailError ? memberEmailErrorId : undefined,
    })
    .value(model.value)
    .on("input", ({ value }) => Message.Changed({ value }));
  const submitButton = button(h, {
    props: { type: "submit", disabled, focusableWhenDisabled: true },
  }).children(sharing ? "Create shared area" : "Send invitation");

  return h.form
    .class(
      sharing
        ? "settings-workspace-form"
        : "settings-workspace-form settings-workspace-member-form",
    )
    .on("submit", Message.Submitted(), { preventDefault: "always" })
    .children(
      field(
        sharing ? "Shared area name" : "Sign-in email",
        sharing
          ? input.id("workspace-shared-area-name")
          : input.id("workspace-invite-email").ref(inviteEmail),
        h,
      ),
      Checkbox(h, {
        props: {
          controlId: "workspace-content-consent",
          label: sharing
            ? "I understand that members can view and edit content created in the shared area. My existing items and default captures stay private."
            : "Allow this person to view and edit existing and future workspace content",
          checked: model.confirmSharedContent,
          disabled: busy,
          accent: null,
        },
        onEmit: ({ checked }) =>
          Message.ConfirmedContentSharing({ confirmed: checked }),
      }),
      sharing
        ? submitButton
        : h.div.class("settings-workspace-actions").children(
            submitButton,
            button(h, {
              variant: "outline",
              props: { disabled, focusableWhenDisabled: true },
              onPress: Message.SubmittedAdd(),
            }).children("Add member"),
          ),
      emailError
        ? alert(
            {
              message:
                emailError.suggestAccountInvitation && !canInviteAccounts
                  ? `${emailError.error} Ask the instance owner to send an account invitation.`
                  : emailError.error,
              severity: "error",
              announcement: "alert",
              messageId: memberEmailErrorId,
              action:
                emailError.suggestAccountInvitation && canInviteAccounts
                  ? h.a
                      .attr("href", settingsSectionPath("invitations"))
                      .children("Open account invitations")
                  : undefined,
            },
            h,
          )
        : undefined,
    );
};

const workspaceLink = (
  h: Html.H<Message>,
  { id, name }: typeof Workspace.Type,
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

const membershipDialogId = "workspace-membership-confirmation";
const leaveButtonId = "leave-workspace";
const removeMemberButtonId = (accountId: string) =>
  `remove-member-${accountId}`;
const transferButtonId = (accountId: string) =>
  `transfer-ownership-${accountId}`;

const membershipDialog = (h: Html.H<Message>, model: Model) => {
  if (!model.confirmation) return undefined;
  const content = Confirmation.match(model.confirmation, {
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
  return AlertDialog(h, {
    key: membershipDialogId,
    props: {
      config: {
        ...content,
        id: membershipDialogId,
        open: model.membershipDialogOpen,
        pending: model.request !== null,
        disabled: false,
        error: model.error,
      },
    },
    onEmit: {
      Confirmed: () => Message.ConfirmedMembershipAction(),
      Dismissed: () => Message.DismissedMembershipDialog(),
      Closed: () => Message.ClosedMembershipDialog(),
    },
  });
};

const membershipTrigger = (
  h: Html.H<Message>,
  model: Model,
  {
    id,
    expanded,
    label,
    ariaLabel,
    message,
    size,
  }: {
    id: string;
    expanded: boolean;
    label: string;
    ariaLabel?: string;
    message: Message;
    size?: "sm";
  },
) =>
  button(h, {
    variant: "outline",
    size,
    props: { disabled: model.request !== null },
    onPress: message,
  })
    .attrs({
      id,
      "aria-label": ariaLabel,
      "aria-haspopup": "dialog",
      "aria-controls": expanded ? membershipDialogId : undefined,
      "aria-expanded": expanded ? "true" : "false",
    })
    .children(label);

const memberActions = (
  h: Html.H<Message>,
  model: Model,
  { accountId, email, active }: typeof Member.Type,
  canTransfer: boolean,
) => {
  const confirmation = model.confirmation;
  return h.div
    .class("settings-workspace-actions settings-workspace-roster-actions")
    .children(
      canTransfer && active && email
        ? membershipTrigger(h, model, {
            id: transferButtonId(accountId),
            expanded:
              model.membershipDialogOpen &&
              confirmation?._tag === "Transfer" &&
              confirmation.accountId === accountId,
            ariaLabel: `Transfer ownership to ${email}`,
            label: "Transfer ownership",
            size: "sm",
            message: Message.RequestedTransfer({ accountId }),
          })
        : undefined,
      membershipTrigger(h, model, {
        id: removeMemberButtonId(accountId),
        expanded:
          model.membershipDialogOpen &&
          confirmation?._tag === "Remove" &&
          confirmation.member.accountId === accountId,
        ariaLabel: `Remove ${email ?? "member"}`,
        label: "Remove",
        size: "sm",
        message: Message.RequestedRemove({ accountId }),
      }),
    );
};

const nameEditor = (
  h: Html.H<Message>,
  model: Model,
  id: string,
  name: string,
  readOnly: boolean,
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

const sharedArea = (
  h: Html.H<Message>,
  model: Model,
  data: typeof WorkspaceDetail.Type,
) =>
  h.section
    .class("settings-section")
    .children(
      h.h2("Shared area"),
      data.sharedArea
        ? itemGroup([workspaceLink(h, data.sharedArea)], h)
        : h.p(
            "The shared area starts empty and only you can access it. You can review each recipient before sending an invitation or adding them directly.",
          ),
      h.p(
        data.privateItemCount === undefined
          ? "Existing items stay in your private area."
          : `Your ${data.privateItemCount} existing workspace ${data.privateItemCount === 1 ? "item stays" : "items stay"} in the private area.`,
        " Contacts, Mail, Calendar, Chat and Vault keep their current access rules.",
      ),
      h.p(
        "Default captures, including from the extension, CLI and older clients, go to your private area. Choose the shared area when you want to create something there.",
      ),
      data.sharedArea ? undefined : membershipForm(h, model, true),
    );

const membership = (
  h: Html.H<Message>,
  model: Model,
  data: typeof WorkspaceDetail.Type,
  canInviteAccounts: boolean,
) => [
  h.section
    .class("settings-section")
    .children(
      h.h2("Add or invite a member"),
      h.p(
        "An invitation requires acceptance in Settings. Adding a member gives them immediate access without asking them to accept.",
      ),
      membershipForm(h, model, false, canInviteAccounts),
    ),
  h.section.class("settings-section").children(
    h.h2("Members"),
    itemGroup(
      data.members.map((member) =>
        item(
          {
            key: member.accountId,
            title: member.email ?? "Email unavailable",
            description: h.span(
              member.role === "owner"
                ? "Owner"
                : member.active === false
                  ? "Disabled member"
                  : "Member",
            ),
            variant: "outline",
            action:
              member.role === "member"
                ? memberActions(h, model, member, !data.initialWorkspaceArea)
                : undefined,
          },
          h,
        ),
      ),
      h,
    ),
  ),
  h.section.class("settings-section").children(
    h.h2("Pending invitations"),
    data.invitations.length
      ? itemGroup(
          data.invitations.map(({ id, email }) =>
            item(
              {
                key: id,
                title: email ?? "Email unavailable",
                variant: "outline",
                action: button(h, {
                  variant: "outline",
                  size: "sm",
                  props: { disabled: model.request !== null },
                  onPress: Message.CanceledInvite({ invitationId: id }),
                })
                  .attr(
                    "aria-label",
                    `Cancel invitation to ${email ?? "this account"}`,
                  )
                  .children("Cancel invitation"),
              },
              h,
            ),
          ),
          h,
        )
      : h.p("No pending invitations."),
  ),
];

const workspaceDetail = (
  h: Html.H<Message>,
  model: Model,
  data: typeof WorkspaceDetail.Type,
  canInviteAccounts: boolean,
) => [
  h.section.class("settings-section").children(
    h.p(
      !data.membershipOpen
        ? "This is the private area of your initial workspace."
        : data.initialWorkspaceArea
          ? "This is the shared area of an initial workspace."
          : data.role === "owner"
            ? "You own this workspace. Transfer ownership to an active member before leaving."
            : "You’re a member of this workspace.",
    ),
    nameEditor(h, model, data.id, data.name, data.role !== "owner"),
    data.role === "member"
      ? membershipTrigger(h, model, {
          id: leaveButtonId,
          expanded:
            model.membershipDialogOpen && model.confirmation?._tag === "Leave",
          label: "Leave workspace",
          message: Message.RequestedLeave(),
        })
      : undefined,
  ),
  ...(data.role === "owner"
    ? data.membershipOpen
      ? membership(h, model, data, canInviteAccounts)
      : [sharedArea(h, model, data)]
    : []),
];

const detailView = (
  h: Html.H<Message>,
  model: Model,
  canInviteAccounts: boolean,
) => {
  const { workspaceId, data, request, names } = model;
  if (!workspaceId) return h.div;
  const draft = names[workspaceId];
  return h.div.class("settings-workspaces").children(
    h.div(
      h.a
        .id("all-workspaces")
        .ref(allWorkspaces)
        .attr("href", workspaceSettingsOverviewPath)
        .children("All workspaces"),
    ),
    alert(
      { message: model.status, severity: "success", announcement: "status" },
      h,
    ),
    alert(
      {
        message: model.membershipDialogOpen ? null : model.error,
        severity: "error",
        announcement: "alert",
        action: data
          ? undefined
          : button(h, {
              variant: "outline",
              onPress: Message.Retried(),
            }).children("Try again"),
      },
      h,
    ),
    membershipDialog(h, model),
    data
      ? workspaceDetail(h, model, data, canInviteAccounts)
      : request
        ? h.div
            .class("settings-loading")
            .children(spinner("Loading workspaces", h))
        : draft
          ? nameEditor(h, model, workspaceId, draft.value, true)
          : undefined,
  );
};
