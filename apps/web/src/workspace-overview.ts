import {
  alert,
  buttonElement as button,
  field,
  inputClassName,
  item,
  itemGroup,
  spinner,
} from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import { Command, UiSchema, View } from "effect/ui";
import { Html } from "effect/ui/html";
import { workspaceSettingsPath } from "./settings-route.ts";
import {
  changeWorkspaceSettings,
  loadWorkspaceList,
} from "./workspace-settings-client.ts";
import {
  acceptWorkspaceInvitationApi,
  CreateWorkspace,
  Workspace,
  WorkspaceId,
  WorkspaceList,
  workspaceNameLimit,
  workspacesApi,
} from "./workspaces-contract.ts";

export const Props = Schema.Struct({
  accountId: Schema.String,
  visible: Schema.Boolean,
  revision: Schema.Natural,
});
export type Props = typeof Props.Type;

export const Events = UiSchema.TaggedEnum({
  InvitationCountChanged: { count: Schema.Natural },
  SessionExpired: {},
});

const Model = Schema.Struct({
  data: Schema.NullOr(WorkspaceList),
  name: Schema.String,
  busy: Schema.Boolean,
  refreshPending: Schema.Boolean,
  loadError: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  status: Schema.NullOr(Schema.String),
});
type Model = typeof Model.Type;

const Action = UiSchema.TaggedEnum({
  Create: { name: Schema.String },
  Accept: { invitationId: WorkspaceId, sharesContent: Schema.Boolean },
});
type Action = typeof Action.Type;

export const Message = UiSchema.TaggedEnum({
  SourceChanged: { entering: Schema.Boolean },
  Retried: {},
  ChangedName: { name: Schema.String },
  Submitted: {},
  Accepted: { invitationId: WorkspaceId },
  Loaded: { data: WorkspaceList },
  LoadFailed: { error: Schema.String },
  Saved: { action: Action },
  SaveFailed: { error: Schema.String },
  SessionExpired: {},
});
type Message = typeof Message.Type;

export const Load = Command.make(
  "LoadWorkspaceOverview",
  { args: { accountId: Schema.String } },
  ({ accountId }) =>
    loadWorkspaceList(accountId).pipe(
      Effect.match({
        onSuccess: (data) => Message.Loaded({ data }),
        onFailure: ({ status, error }) =>
          status === 401
            ? Message.SessionExpired()
            : Message.LoadFailed({ error }),
      }),
    ),
);

const Save = Command.make(
  "SaveWorkspaceOverview",
  { args: { accountId: Schema.String, action: Action } },
  ({ accountId, action }) => {
    const [path, body] = Action.match(action, {
      Create: ({ name }) => [workspacesApi, { name }] as const,
      Accept: ({ invitationId, sharesContent }) =>
        [
          acceptWorkspaceInvitationApi(invitationId),
          sharesContent ? { confirmSharedContent: true } : {},
        ] as const,
    });
    return changeWorkspaceSettings(accountId, path, "POST", body).pipe(
      Effect.match({
        onSuccess: () => Message.Saved({ action }),
        onFailure: ({ status, error }) =>
          status === 401
            ? Message.SessionExpired()
            : Message.SaveFailed({ error }),
      }),
    );
  },
);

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

const workspaceList = (
  h: Html.H<Message>,
  workspaces: readonly (typeof Workspace.Type)[],
  emptyMessage: string,
) =>
  workspaces.length
    ? itemGroup(
        workspaces.map((workspace) => workspaceLink(h, workspace)),
        h,
      )
    : h.p(emptyMessage);

const createForm = (h: Html.H<Message>, { name, busy }: Model) =>
  h.form
    .class("settings-workspace-form")
    .on("submit", Message.Submitted(), { preventDefault: "always" })
    .children(
      field(
        "Workspace name",
        h.input
          .class(inputClassName)
          .attrs({
            id: "workspace-name",
            type: "text",
            autocomplete: "off",
            maxlength: String(workspaceNameLimit),
            required: "",
            readonly: busy ? "" : undefined,
            "data-slot": "input",
          })
          .value(name)
          .on("input", ({ value }) => Message.ChangedName({ name: value })),
        h,
      ),
      button(h, {
        props: { type: "submit", disabled: busy, focusableWhenDisabled: true },
      }).children("Create workspace"),
    );

const lists = (
  h: Html.H<Message>,
  data: typeof WorkspaceList.Type,
  model: Model,
) => [
  data.initialWorkspace
    ? h.section
        .class("settings-section")
        .children(
          h.h2("Initial workspace"),
          itemGroup([workspaceLink(h, data.initialWorkspace)], h),
          h.p(
            "Your initial workspace is private. Open it to set up a shared area.",
          ),
        )
    : undefined,
  h.section.class("settings-section").children(
    h.h2("Owned workspaces"),
    workspaceList(
      h,
      data.workspaces.filter(({ role }) => role === "owner"),
      "You haven’t created any other workspaces.",
    ),
    createForm(h, model),
  ),
  h.section.class("settings-section").children(
    h.h2("Joined workspaces"),
    workspaceList(
      h,
      data.workspaces.filter(({ role }) => role === "member"),
      "You haven’t joined any other workspaces.",
    ),
  ),
  h.section.class("settings-section").children(
    h.h2("Pending invitations"),
    data.invitations.length
      ? itemGroup(
          data.invitations.map(({ id, name, sharesContent }) =>
            item(
              {
                key: id,
                title: name,
                description: h.span(
                  sharesContent
                    ? "Joining lets you view and edit existing and future workspace content."
                    : "This invitation is for membership only. It does not grant access to workspace items.",
                ),
                variant: "outline",
                action: button(h, {
                  size: "sm",
                  props: { disabled: model.busy },
                  onPress: Message.Accepted({ invitationId: id }),
                })
                  .attr("aria-label", `Accept invitation to ${name}`)
                  .children("Accept"),
              },
              h,
            ),
          ),
          h,
        )
      : h.p("You have no pending workspace invitations."),
  ),
];

export const WorkspaceOverview = Html.component({
  name: "WorkspaceOverview",
  props: Props,
  model: Model,
  message: Message,
  events: Events,
}).make({
  init: ($) =>
    $.set({
      data: null,
      name: "",
      busy: true,
      refreshPending: false,
      loadError: null,
      error: null,
      status: null,
    }).run(Load.make({ accountId: $.props.accountId })),
  onPropsChange: (props, previous) => {
    const entering = props.visible && !previous.visible;
    const refresh = props.revision !== previous.revision;
    return entering || refresh
      ? Message.SourceChanged({ entering })
      : undefined;
  },
  update: {
    SourceChanged: ($, { entering }) => {
      if ($.model.busy) return $.evolve({ refreshPending: true });
      return $.evolve({
        busy: true,
        loadError: null,
        ...(entering ? { name: "", error: null, status: null } : {}),
      }).run(Load.make({ accountId: $.props.accountId }));
    },
    Retried: ($) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true, loadError: null }).run(
            Load.make({ accountId: $.props.accountId }),
          ),
    ChangedName: ($, { name }) => $.evolve({ name, error: null, status: null }),
    Submitted: ($) => {
      if ($.model.busy || !$.model.data) return $.model;
      const parsed = Schema.decodeUnknownOption(CreateWorkspace)({
        name: $.model.name,
      });
      return Option.isSome(parsed)
        ? $.evolve({ busy: true, error: null, status: null }).run(
            Save.make({
              accountId: $.props.accountId,
              action: Action.Create(parsed.value),
            }),
          )
        : $.evolve({ error: "Enter a workspace name.", status: null });
    },
    Accepted: ($, { invitationId }) => {
      if ($.model.busy) return $.model;
      const invitation = $.model.data?.invitations.find(
        ({ id }) => id === invitationId,
      );
      return invitation
        ? $.evolve({ busy: true, error: null, status: null }).run(
            Save.make({
              accountId: $.props.accountId,
              action: Action.Accept({
                invitationId,
                sharesContent: invitation.sharesContent === true,
              }),
            }),
          )
        : $.model;
    },
    Loaded: ($, { data }) =>
      $.model.refreshPending
        ? $.evolve({ refreshPending: false }).run(
            Load.make({ accountId: $.props.accountId }),
          )
        : $.evolve({ data, busy: false }).emit(
            Events.InvitationCountChanged({ count: data.invitations.length }),
          ),
    LoadFailed: ($, { error }) =>
      $.model.refreshPending
        ? $.evolve({ refreshPending: false }).run(
            Load.make({ accountId: $.props.accountId }),
          )
        : $.evolve({ data: null, busy: false, loadError: error }).emit(
            Events.InvitationCountChanged({ count: 0 }),
          ),
    Saved: ($, { action }) =>
      $.evolve({
        refreshPending: false,
        ...(action._tag === "Create"
          ? { name: "", status: "Workspace created." }
          : { status: "Invitation accepted." }),
      }).run(Load.make({ accountId: $.props.accountId })),
    SaveFailed: ($, { error }) =>
      $.model.refreshPending
        ? $.evolve({ error, refreshPending: false }).run(
            Load.make({ accountId: $.props.accountId }),
          )
        : $.evolve({ error, busy: false }),
    SessionExpired: ($) => $.emit(Events.SessionExpired()),
  },
  view: (h, model) => {
    if (!h.props.visible) return View.text("");
    return h.div.class("settings-workspaces").children(
      alert(
        { message: model.status, severity: "success", announcement: "status" },
        h,
      ),
      alert(
        {
          message: model.loadError ?? model.error,
          severity: "error",
          announcement: "alert",
          action: model.loadError
            ? button(h, {
                variant: "outline",
                onPress: Message.Retried(),
              }).children("Try again")
            : undefined,
        },
        h,
      ),
      model.data
        ? lists(h, model.data, model)
        : model.busy
          ? h.div
              .class("settings-loading")
              .children(spinner("Loading workspaces", h))
          : undefined,
    );
  },
});
