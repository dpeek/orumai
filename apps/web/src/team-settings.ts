import {
  alert,
  button,
  Dialog,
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
import { settingsSectionPath, teamSettingsPath } from "./settings-route.ts";
import {
  acceptTeamInvitationApi,
  AddTeamMember,
  CreateTeam,
  RenameTeam,
  teamApi,
  TeamDetail,
  TeamId,
  teamInvitationsApi,
  teamInviteRecipientUnavailable,
  TeamList,
  teamMemberApi,
  teamMembersApi,
  teamNameLimit,
  teamsApi,
} from "./teams-contract.ts";

const Action = defineMessageUnion({
  Create: { name: Schema.String },
  Rename: { teamId: TeamId, name: Schema.String },
  Invite: { teamId: TeamId, email: Schema.String },
  Add: { teamId: TeamId, email: Schema.String },
  Accept: { invitationId: TeamId },
  Remove: { teamId: TeamId, accountId: Schema.String },
});
type Action = typeof Action.Type;

const ViewData = Schema.Union([TeamList, TeamDetail]);
const Resource = Schema.NullOr(TeamId);
const Member = TeamDetail.fields.members.value;
const MemberEmailError = Schema.Struct({
  error: Schema.String,
  suggestAccountInvitation: Schema.Boolean,
});

export const Model = Schema.Struct({
  teamId: Resource,
  data: Schema.NullOr(ViewData),
  request: Schema.NullOr(TeamId),
  value: Schema.String,
  error: Schema.NullOr(Schema.String),
  memberEmailError: Schema.NullOr(MemberEmailError),
  rename: Schema.NullOr(
    Schema.Struct({
      value: Schema.String,
      error: Schema.NullOr(Schema.String),
    }),
  ),
  status: Schema.NullOr(Schema.String),
  removing: Schema.NullOr(Member),
  dialog: Dialog.Model,
});
type Model = typeof Model.Type;

export const initial: Model = {
  teamId: null,
  data: null,
  request: null,
  value: "",
  error: null,
  memberEmailError: null,
  rename: null,
  status: null,
  removing: null,
  dialog: Dialog.init({ id: "remove-team-member" }),
};

export const Message = defineMessageUnion({
  Requested: { teamId: Resource },
  Left: {},
  Changed: { value: Schema.String },
  Submitted: {},
  SubmittedAdd: {},
  RequestedRename: {},
  ChangedName: { value: Schema.String },
  SubmittedName: {},
  CancelledRename: {},
  Accepted: { invitationId: TeamId },
  RequestedRemove: { accountId: Schema.String },
  ConfirmedRemove: {},
  GotDialogMessage: { message: Dialog.Message },
  Loaded: { request: TeamId, data: ViewData },
  Saved: { request: TeamId, action: Action },
  Failed: { request: TeamId, error: Schema.String, loading: Schema.Boolean },
  RenameFailed: { request: TeamId, error: Schema.String },
  MemberEmailFailed: {
    request: TeamId,
    email: Schema.String,
    ...MemberEmailError.fields,
  },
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

const responseError = Schema.Struct({
  error: Schema.String,
  code: Schema.optionalKey(Schema.String),
});
const failed = "Could not connect to Teams. Try again.";
const load = Command.define("LoadTeams", {
  args: { request: TeamId, teamId: Resource },
  messages: [Message.Loaded, Message.Failed],
  execute: ({ request, teamId }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(teamId ? teamApi(teamId) : teamsApi, {
        signal,
      });
      const body: unknown = await response.json();
      if (!response.ok)
        return Message.Failed({
          request,
          loading: true,
          error: Schema.decodeUnknownSync(responseError)(body).error,
        });
      const data = teamId
        ? Schema.decodeUnknownSync(TeamDetail)(body)
        : Schema.decodeUnknownSync(TeamList)(body);
      return Message.Loaded({ request, data });
    }).pipe(
      Effect.orElseSucceed(() =>
        Message.Failed({ request, error: failed, loading: true }),
      ),
    ),
});

const save = Command.define("SaveTeamSettings", {
  args: { request: TeamId, action: Action },
  messages: [
    Message.Saved,
    Message.Failed,
    Message.RenameFailed,
    Message.MemberEmailFailed,
  ],
  execute: ({ request, action }) => {
    const failure = (error: string) =>
      action._tag === "Rename"
        ? Message.RenameFailed({ request, error })
        : Message.Failed({ request, loading: false, error });
    return Effect.tryPromise(async (signal) => {
      const [url, method, body] = Action.match<
        readonly [string, string, object?]
      >(action, {
        Create: ({ name }) => [teamsApi, "POST", { name }],
        Rename: ({ teamId, name }) => [teamApi(teamId), "PATCH", { name }],
        Invite: ({ teamId, email }) => [
          teamInvitationsApi(teamId),
          "POST",
          { email },
        ],
        Add: ({ teamId, email }) => [teamMembersApi(teamId), "POST", { email }],
        Accept: ({ invitationId }) => [
          acceptTeamInvitationApi(invitationId),
          "POST",
        ],
        Remove: ({ teamId, accountId }) => [
          teamMemberApi(teamId, accountId),
          "DELETE",
        ],
      });
      const response = await fetch(url, {
        method,
        headers: {
          "x-effect-auth-csrf": "1",
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal,
      });
      if (response.ok) return Message.Saved({ request, action });
      const { error, code } = Schema.decodeUnknownSync(responseError)(
        await response.json(),
      );
      const suggestAccountInvitation =
        action._tag === "Invite" &&
        response.status === 404 &&
        code === teamInviteRecipientUnavailable;
      if (action._tag === "Add" || suggestAccountInvitation)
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

const renameInputId = "team-rename-name";
const editNameButtonId = "team-edit-name";
const focusRename = Command.define("FocusTeamRename", {
  args: { id: Schema.String },
  messages: [Message.Focused],
  execute: ({ id }) =>
    focus(`#${id}`, { preventScroll: true }).pipe(
      Effect.ignore,
      Effect.as(Message.Focused()),
    ),
});

const focusInvite = Command.define("FocusTeamInvite", {
  messages: [Message.Focused],
  execute: focus("#team-invite-email", { preventScroll: true }).pipe(
    Effect.ignore,
    Effect.as(Message.Focused()),
  ),
});

const reload = (
  model: Model,
  teamId = model.teamId,
): Update.Return<Model, Message> => {
  const request = crypto.randomUUID();
  return {
    model: { ...model, teamId, request, error: null },
    commands: [load({ request, teamId })],
  };
};

const submit = (
  model: Model,
  action: Action,
): Update.Return<Model, Message> => {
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
    commands: [save({ request, action })],
  };
};

const statusFor = {
  Create: "Team created.",
  Rename: "Team renamed.",
  Invite: "Invitation sent.",
  Add: "Member added.",
  Accept: "Invitation accepted.",
  Remove: "Member removed.",
} satisfies Record<Action["_tag"], string>;

export const update = (
  model: Model,
  message: Message,
): Update.Return<Model, Message> => {
  if ("request" in message && message.request !== model.request)
    return { model };
  const detail = model.data && "members" in model.data ? model.data : null;
  return Message.match<Update.Return<Model, Message>>(message, {
    Left: () => ({
      ...foldDialog(model, Dialog.Message.Unmounted()),
      model: initial,
    }),
    Requested: ({ teamId }) =>
      model.request ? { model } : reload(model, teamId),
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
      if (detail?.role === "owner")
        return submit(
          model,
          Action.Invite({ teamId: detail.id, email: model.value }),
        );
      if (detail) return { model };
      const value = Schema.decodeUnknownOption(CreateTeam)({
        name: model.value,
      });
      if (Option.isNone(value))
        return { model: { ...model, error: "Enter a team name." } };
      return submit(model, Action.Create(value.value));
    },
    SubmittedAdd: () => {
      if (model.request || model.removing || detail?.role !== "owner")
        return { model };
      if (
        Option.isNone(
          Schema.decodeUnknownOption(AddTeamMember)({ email: model.value }),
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
        Action.Add({ teamId: detail.id, email: model.value }),
      );
    },
    RequestedRename: () =>
      model.request || model.removing || detail?.role !== "owner"
        ? { model }
        : {
            model: {
              ...model,
              rename: { value: detail.name, error: null },
              status: null,
            },
            commands: [focusRename({ id: renameInputId })],
          },
    ChangedName: ({ value }) =>
      model.rename && !model.request
        ? { model: { ...model, rename: { value, error: null } } }
        : { model },
    SubmittedName: () => {
      if (
        model.request ||
        model.removing ||
        !model.rename ||
        detail?.role !== "owner"
      )
        return { model };
      const name = Schema.decodeUnknownOption(RenameTeam)({
        name: model.rename.value,
      });
      if (Option.isNone(name))
        return {
          model: {
            ...model,
            rename: { ...model.rename, error: "Enter a team name." },
          },
          commands: [focusRename({ id: renameInputId })],
        };
      return submit(
        { ...model, rename: { ...model.rename, error: null } },
        Action.Rename({ teamId: detail.id, ...name.value }),
      );
    },
    CancelledRename: () =>
      model.request
        ? { model }
        : {
            model: { ...model, rename: null },
            commands: [focusRename({ id: editNameButtonId })],
          },
    Accepted: ({ invitationId }) =>
      model.request ||
      !model.data ||
      !("teams" in model.data) ||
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
        ? foldDialog(
            { ...model, removing: member, error: null, status: null },
            Dialog.Message.RequestedOpen(),
          )
        : { model };
    },
    ConfirmedRemove: () =>
      model.request ||
      !model.dialog.isOpen ||
      !model.removing ||
      detail?.role !== "owner"
        ? { model }
        : submit(
            model,
            Action.Remove({
              teamId: detail.id,
              accountId: model.removing.accountId,
            }),
          ),
    GotDialogMessage: ({ message }) => {
      switch (message._tag) {
        case "RequestedClose":
          return model.request ? { model } : foldDialog(model, message);
        case "CompletedCloseDialog":
          return {
            model: {
              ...model,
              removing: null,
              error: model.status ? model.error : null,
            },
            ...(model.status === statusFor.Remove
              ? { commands: [focusInvite()] }
              : {}),
          };
        case "Unmounted":
        case "FailedShowDialog":
        case "FailedAcquireResources":
          return foldDialog({ ...model, removing: null }, message);
        default:
          return foldDialog(model, message);
      }
    },
    Loaded: ({ data }) => ({ model: { ...model, data, request: null } }),
    Failed: ({ error, loading }) => ({
      model: {
        ...model,
        data: loading ? null : model.data,
        error,
        request: null,
      },
    }),
    RenameFailed: ({ error }) => ({
      model: {
        ...model,
        request: null,
        rename: model.rename && { ...model.rename, error },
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
      if (action._tag === "Rename" && detail)
        return {
          model: {
            ...model,
            data: { ...detail, name: action.name },
            request: null,
            rename: null,
            status: statusFor.Rename,
          },
          commands: [focusRename({ id: editNameButtonId })],
        };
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
      return Update.combine(next, [
        (current) =>
          action._tag === "Remove"
            ? foldDialog(current, Dialog.Message.RequestedClose())
            : { model: current },
        (current) => reload(current),
      ]);
    },
    Focused: () => ({ model }),
  });
};

const memberEmailErrorId = "team-member-email-error";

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
      children: [membership ? "Send invitation" : "Create team"],
    },
    h,
  );
  return h.form(
    [
      h.Class(
        membership
          ? "settings-team-form settings-team-member-form"
          : "settings-team-form",
      ),
      h.OnSubmit(Message.Submitted()),
    ],
    [
      field(
        membership ? "Sign-in email" : "Team name",
        input(
          [
            h.Id(membership ? "team-invite-email" : "team-name"),
            h.Type(membership ? "email" : "text"),
            h.Autocomplete("off"),
            h.Maxlength(membership ? 320 : teamNameLimit),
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
            [h.Class("settings-team-actions")],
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
                      ["Open Settings → Invitations"],
                    )
                  : undefined,
            },
            h,
          )
        : h.empty,
    ],
  );
};

const teamListView = (
  data: typeof TeamList.Type,
  model: Model,
  h: HtmlBuilder<Message>,
) => [
  h.section(
    [h.Class("settings-section")],
    [
      h.h2([], ["Your teams"]),
      data.teams.length
        ? itemGroup(
            data.teams.map(({ id, name, role }) =>
              item(
                {
                  key: id,
                  title: name,
                  href: teamSettingsPath(id),
                  description: h.span(
                    [],
                    [role === "owner" ? "Owner" : "Member"],
                  ),
                  variant: "outline",
                },
                h,
              ),
            ),
            h,
          )
        : h.p([], ["You don’t belong to any teams yet."]),
      form(model, h),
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
        : h.p([], ["You have no pending team invitations."]),
    ],
  ),
];

const removeDialog = (model: Model, h: HtmlBuilder<Message>) =>
  Dialog.view(
    {
      model: model.dialog,
      title: "Remove team member?",
      alertDescription: `${model.removing?.email ?? "This member"} will lose their membership in this team.`,
      toParentMessage: toDialogMessage,
      content: (initialFocus) =>
        h.form(
          [h.Class("settings-section"), h.OnSubmit(Message.ConfirmedRemove())],
          [
            alert(
              {
                message: model.error,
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
                    disabled: model.request !== null,
                    attributes: initialFocus,
                    onClick: toDialogMessage(Dialog.Message.RequestedClose()),
                    children: ["Cancel"],
                  },
                  h,
                ),
                button(
                  {
                    type: "submit",
                    variant: "destructive",
                    disabled: model.request !== null,
                    focusableWhenDisabled: true,
                    children: ["Remove member"],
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

const renameForm = (
  draft: NonNullable<Model["rename"]>,
  busy: boolean,
  h: HtmlBuilder<Message>,
) => {
  const errorId = "team-rename-error";
  return h.form(
    [
      h.Class("settings-section"),
      h.Novalidate(true),
      h.OnSubmit(Message.SubmittedName()),
    ],
    [
      field(
        "Team name",
        input(
          [
            h.Id(renameInputId),
            h.Autocomplete("off"),
            h.Maxlength(teamNameLimit),
            h.Required(true),
            h.Readonly(busy),
            h.Value(draft.value),
            h.OnInput((value) => Message.ChangedName({ value })),
            ...(draft.error ? [h.AriaDescribedBy(errorId)] : []),
          ],
          h,
        ),
        h,
      ),
      alert(
        {
          message: draft.error,
          severity: "error",
          announcement: "alert",
          messageId: errorId,
        },
        h,
      ),
      h.div(
        [h.Class("settings-team-actions")],
        [
          button(
            {
              type: "submit",
              disabled: busy,
              focusableWhenDisabled: true,
              children: ["Save name"],
            },
            h,
          ),
          button(
            {
              variant: "outline",
              disabled: busy,
              onClick: Message.CancelledRename(),
              children: ["Cancel"],
            },
            h,
          ),
        ],
      ),
    ],
  );
};

const teamDetailView = (
  data: typeof TeamDetail.Type,
  model: Model,
  canInviteAccounts: boolean,
  h: HtmlBuilder<Message>,
) => [
  h.section(
    [h.Class("settings-section")],
    [
      h.h2([], [data.name]),
      h.p(
        [],
        [
          data.role === "owner"
            ? "You own this team."
            : "You’re a member of this team.",
        ],
      ),
      data.role === "owner"
        ? model.rename
          ? renameForm(model.rename, model.request !== null, h)
          : h.div(
              [],
              [
                button(
                  {
                    variant: "outline",
                    size: "sm",
                    attributes: [h.Id(editNameButtonId)],
                    disabled: model.request !== null,
                    onClick: Message.RequestedRename(),
                    children: ["Edit name"],
                  },
                  h,
                ),
              ],
            )
        : h.empty,
    ],
  ),
  ...(data.role === "owner"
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
                              dialogId: model.dialog.id,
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
        removeDialog(model, h),
      ]
    : []),
];

export const view = Submodel.defineView<
  Model,
  Message,
  { canInviteAccounts: boolean }
>((model, { canInviteAccounts }, h) =>
  h.div(
    [h.Class("settings-teams")],
    [
      ...(model.teamId
        ? [
            h.div(
              [],
              [h.a([h.Href(settingsSectionPath("teams"))], ["All teams"])],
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
                  onClick: Message.Requested({ teamId: model.teamId }),
                  children: ["Try again"],
                },
                h,
              )
            : undefined,
        },
        h,
      ),
      ...(model.data
        ? "teams" in model.data
          ? teamListView(model.data, model, h)
          : teamDetailView(model.data, model, canInviteAccounts, h)
        : model.request
          ? [
              h.div(
                [h.Class("settings-loading")],
                [spinner("Loading teams", h)],
              ),
            ]
          : []),
    ],
  ),
);
