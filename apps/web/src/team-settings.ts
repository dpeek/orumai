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
import * as Name from "./settings-name.ts";
import { view as nameView } from "./settings-name-view.ts";
import { settingsSectionPath, teamSettingsPath } from "./settings-route.ts";
import {
  acceptTeamInvitationApi,
  AddTeamMember,
  CreateTeam,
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
  names: Schema.Record(Schema.String, Name.Draft),
  refreshNames: Schema.Boolean,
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
  names: {},
  refreshNames: false,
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
  GotNameMessage: { teamId: TeamId, message: Name.Message },
  Accepted: { invitationId: TeamId },
  RequestedRemove: { accountId: Schema.String },
  ConfirmedRemove: {},
  GotDialogMessage: { message: Dialog.Message },
  Loaded: { request: TeamId, data: ViewData },
  Saved: { request: TeamId, action: Action },
  Failed: {
    request: TeamId,
    error: Schema.String,
    loading: Schema.Boolean,
    accessRemoved: Schema.optionalKey(Schema.Boolean),
  },
  SignedOut: { request: TeamId },
  MemberEmailFailed: {
    request: TeamId,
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
    Name.hasUnsavedChanges(draft, Name.team(id)),
  );

const toNameMessage = (teamId: string) => (message: Name.Message) =>
  Message.GotNameMessage({ teamId, message });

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
  messages: [Message.Loaded, Message.Failed, Message.SignedOut],
  execute: ({ request, teamId }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(teamId ? teamApi(teamId) : teamsApi, {
        signal,
      });
      if (response.status === 401) return Message.SignedOut({ request });
      const body: unknown = await response.json();
      if (!response.ok)
        return Message.Failed({
          request,
          loading: true,
          accessRemoved: response.status === 403 || response.status === 404,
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
    Message.SignedOut,
    Message.MemberEmailFailed,
  ],
  execute: ({ request, action }) => {
    const failure = (error: string) =>
      Message.Failed({ request, loading: false, error });
    return Effect.tryPromise(async (signal) => {
      const [url, method, body] = Action.match<
        readonly [string, string, object?]
      >(action, {
        Create: ({ name }) => [teamsApi, "POST", { name }],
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
      if (response.status === 401) return Message.SignedOut({ request });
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
    model: { ...model, teamId, request, error: null, refreshNames: false },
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
  Invite: "Invitation sent.",
  Add: "Member added.",
  Accept: "Invitation accepted.",
  Remove: "Member removed.",
} satisfies Record<Action["_tag"], string>;

const markAccessRemoved = (model: Model) => {
  const id = model.teamId;
  const draft = id ? model.names[id] : undefined;
  return id && draft
    ? { ...model.names, [id]: Name.accessRemoved(draft) }
    : model.names;
};

const editName = (
  model: Model,
  teamId: string,
  message: Name.Message,
): Result => {
  const { data } = model;
  const detail = data && "members" in data && data.id === teamId ? data : null;
  if (
    (message._tag === "Edited" || message._tag === "Blurred") &&
    detail?.role !== "owner"
  )
    return { model };

  const readOnly = detail?.role === "member";
  const { draft, commands, snapshot, signedOut } = Name.update(
    model.names[teamId] ?? null,
    message,
    Name.team(teamId),
    detail,
    readOnly,
  );
  const names = { ...model.names };
  if (draft) names[teamId] = readOnly ? Name.accessRemoved(draft) : draft;
  else delete names[teamId];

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
      "teams" in data &&
      data.teams.some((team) => team.id === teamId)
    ) {
      next.data = {
        ...data,
        teams: data.teams.map((team) =>
          team.id === teamId ? { ...team, name: snapshot.name } : team,
        ),
      };
      if (!next.request) {
        const refreshing = reload(next);
        return {
          model: refreshing.model,
          commands: [
            ...Command.mapMessages(commands ?? [], toNameMessage(teamId)),
            ...(refreshing.commands ?? []),
          ],
        };
      }
    }
  }
  return {
    model: next,
    commands: Command.mapMessages(commands ?? [], toNameMessage(teamId)),
    ...(signedOut ? { outMessage: { _tag: "SignedOut" } as const } : {}),
  };
};

export const update = (model: Model, message: Message): Result => {
  if ("request" in message && message.request !== model.request)
    return { model };
  const detail = model.data && "members" in model.data ? model.data : null;
  return Message.match<Result>(message, {
    Left: () => {
      const closed = foldDialog(model, Dialog.Message.Unmounted());
      return {
        model: { ...initial, names: model.names },
        commands: closed.commands ?? [],
      };
    },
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
    GotNameMessage: ({ teamId, message }) => editName(model, teamId, message),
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

const nameEditor = (
  model: Model,
  id: string,
  name: string,
  readOnly: boolean,
  h: HtmlBuilder<Message>,
) =>
  nameView(
    Name.team(id),
    {
      id: "team-rename-name",
      label: "Team name",
      name,
      draft: model.names[id] ?? null,
      readOnly,
    },
    h,
    toNameMessage(id),
  );

const teamDetailView = (
  data: typeof TeamDetail.Type,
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
          data.role === "owner"
            ? "You own this team."
            : "You’re a member of this team.",
        ],
      ),
      nameEditor(model, data.id, data.name, data.role !== "owner", h),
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
          : model.teamId && model.names[model.teamId]
            ? [
                nameEditor(
                  model,
                  model.teamId,
                  model.names[model.teamId]?.value ?? "",
                  true,
                  h,
                ),
              ]
            : []),
    ],
  ),
);
