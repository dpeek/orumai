import {
  alert,
  AlertDialog,
  button,
  Checkbox,
  nativeSelect,
  spinner,
} from "@orumai/ui/effect";
import { Effect, Layer, Option, Schema } from "effect";
import * as UI from "effect/ui";
import { BrowserHost, Html } from "effect/ui/html";
import { Command, CustomElement, Render, Submodel, Update } from "foldkit";
import { focus } from "foldkit/dom";
import { defineMessageUnion } from "foldkit/message";
import * as Mount from "foldkit/mount";
import {
  deleteAccountPath,
  disablePilotPath,
  PlatformUsers,
  usersPath,
} from "./account-invitation-contract.ts";
import { adminRequest } from "./admin-settings-client.ts";
import { changeLocation } from "./browser-history.ts";
import { instanceOwnerId } from "./auth-contract.ts";
import {
  MailboxAssignments,
  mailboxAssignmentsApiPath,
  MailboxGrant,
} from "./mail-settings-contract.ts";
import { usersSettingsPath } from "./settings-route.ts";
import * as UserDirectory from "./user-directory.ts";
import {
  isWorkspaceSplit,
  readWorkspaceLayout,
  SaveWorkspaceSplitView,
  WatchWorkspaceWidth,
  WorkspaceLayout,
  workspaceLayoutMessages,
} from "./workspace.ts";

const splitViewKey = "orumai-users-split-view";

const AccountAction = Schema.Literals(["disable", "delete"]);
const RequestedAccountAction = Schema.Struct({
  id: Schema.String,
  kind: AccountAction,
});

export const Model = Schema.Struct({
  users: Schema.NullOr(PlatformUsers),
  request: Schema.NullOr(Schema.String),
  action: Schema.NullOr(RequestedAccountAction),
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
  actionDialogOpen: Schema.Boolean,
  createOpen: Schema.Boolean,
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
  actionDialogOpen: false,
  createOpen: false,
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

const detailMessages = {
  Requested: {},
  RetriedAssignments: {},
  ChoseMailbox: { id: Schema.String },
  AddedMailbox: {},
  EditedGrant: { grant: MailboxGrant },
  RevokedGrant: { mailboxId: MailboxGrant.fields.mailboxId },
  RequestedAction: RequestedAccountAction.fields,
  ConfirmedAction: {},
  DismissedAction: {},
  ClosedAction: {},
};

export const Message = defineMessageUnion({
  ...detailMessages,
  Opened: { id: Schema.NullOr(Schema.String) },
  Left: {},
  ...workspaceLayoutMessages,
  ToggledSplitView: {},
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
  DismissedCreate: {},
  FinishedCreate: {
    createRequest: Schema.String,
    error: Schema.NullOr(Schema.String),
  },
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

const create = Command.define("CreatePlatformUser", {
  args: { createRequest: Schema.String },
  messages: [Message.FinishedCreate],
  execute: ({ createRequest }) =>
    Effect.suspend(() => {
      const form = document.getElementById(UserDirectory.createFormId);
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
          Message.SavedGrant({
            assignmentRequest,
            method,
            grant,
            error: null,
          }),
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
          const list = document.getElementById(UserDirectory.listId);
          if (list && !list.inert) {
            (
              document.getElementById(UserDirectory.rowLinkId(id)) ?? list
            ).focus({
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
  execute: Effect.sync(() => {
    changeLocation("replace", usersSettingsPath());
    return Message.Focused();
  }),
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
          const next = {
            ...current,
            actionDialogOpen: false,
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
    Left: () => ({ model: { ...initial, layout: model.layout } }),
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
    RequestedCreate: () => ({
      model: {
        ...model,
        createOpen: true,
        createError: null,
        createStatus: null,
        deleteStatus: null,
      },
    }),
    SubmittedCreate: () => {
      if (!model.createOpen || model.createRequest) return { model };
      const createRequest = crypto.randomUUID();
      return {
        model: { ...model, createRequest, createError: null },
        commands: [create({ createRequest })],
      };
    },
    DismissedCreate: () => ({
      model: model.createRequest ? model : { ...model, createOpen: false },
    }),
    FinishedCreate: ({ createRequest, error }) => {
      if (createRequest !== model.createRequest) return { model };
      const next = { ...model, createRequest: null, createError: error };
      if (error) return { model: next };
      return reload({
        ...next,
        createStatus: "Account created.",
        createOpen: false,
      });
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
      return {
        model: {
          ...model,
          action: { id, kind },
          actionDialogOpen: true,
          error: null,
          status: null,
          deleteStatus: null,
        },
      };
    },
    ConfirmedAction: () => {
      if (model.request || !model.actionDialogOpen || !model.action)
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
    DismissedAction: () => ({
      model: model.request ? model : { ...model, actionDialogOpen: false },
    }),
    ClosedAction: () =>
      model.actionDialogOpen || !model.action
        ? { model }
        : {
            model: { ...model, action: null },
            commands:
              model.action.kind === "delete" && model.deleteStatus
                ? [ReturnToUsers()]
                : model.status || model.error
                  ? [FocusDetail()]
                  : [],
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
          actionDialogOpen: false,
          action: model.actionDialogOpen ? model.action : null,
          deleteStatus: deleted ? "Account deleted." : model.deleteStatus,
          error: stillSelected ? error : null,
          status:
            stillSelected && !error && kind === "disable"
              ? "Account disabled."
              : null,
        },
        [
          reload,
          (next) => ({
            model: next,
            ...(deleted && stillSelected && !model.actionDialogOpen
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

const FocusOpenedDetail = Mount.define("FocusOpenedUserDetail", {
  messages: [Message.Mounted],
  execute: ({ element }) =>
    Effect.sync(() => {
      if (element instanceof HTMLElement)
        element.focus({ preventScroll: true });
      return Message.Mounted();
    }),
});

export const listView = Submodel.defineView<Model, Message>((model, h) =>
  UserDirectory.view(
    {
      users: model.users,
      selectedId: model.selectedId,
      visible: isListVisible(model),
      loadError: model.loadError,
      status: model.deleteStatus ?? model.createStatus,
      createOpen: model.createOpen,
      createPending: model.createRequest !== null,
      createError: model.createError,
    },
    h,
    {
      retry: Message.Requested,
      submit: Message.SubmittedCreate,
      dismiss: Message.DismissedCreate,
    },
    [
      h.Id(UserDirectory.listId),
      h.Class("workspace-list settings-users-list"),
      h.AriaLabel("Users"),
      h.Role("region"),
      h.Tabindex(-1),
      h.Inert(!isListVisible(model)),
      h.OnMount(WatchWorkspaceWidth()),
    ],
  ),
);

const Detail = Schema.Struct({
  user: Schema.NullOr(PlatformUsers.value),
  usersLoaded: Schema.Boolean,
  listVisible: Schema.Boolean,
  loadError: Model.fields.loadError,
  action: Model.fields.action,
  actionDialogOpen: Model.fields.actionDialogOpen,
  busy: Schema.Boolean,
  error: Model.fields.error,
  status: Model.fields.status,
  assignments: Model.fields.assignments,
  assignmentPending: Schema.Boolean,
  assignmentError: Model.fields.assignmentError,
  assignmentStatus: Model.fields.assignmentStatus,
  mailboxToAdd: Model.fields.mailboxToAdd,
});
type Detail = typeof Detail.Type;

const Interaction = UI.UiSchema.TaggedEnum(detailMessages);
const Events = UI.UiSchema.TaggedEnum({
  Interacted: { interaction: Interaction },
});
const DetailMessage = UI.UiSchema.TaggedEnum({
  Interacted: { interaction: Interaction },
  RestoreAssignmentsFocus: {},
});
type DetailMessage = typeof DetailMessage.Type;
const interact = (interaction: typeof Interaction.Type) =>
  DetailMessage.Interacted({ interaction });

const detailElement = CustomElement.define({
  tag: "orumai-user-detail",
  properties: { detail: Schema.NullOr(Detail) },
  events: { interacted: Events.cases.Interacted },
});

const actionDialogId = "manage-platform-account";
const actionTriggerId = (kind: typeof AccountAction.Type) =>
  `manage-account-${kind}`;

const deleteLabel = (user: Detail["user"]) =>
  user?.deleting ? "Retry deletion" : "Delete account";

const actionTrigger = (
  h: Html.H<DetailMessage>,
  detail: Detail,
  user: NonNullable<Detail["user"]>,
  kind: typeof AccountAction.Type,
) =>
  button(h, {
    size: "sm",
    variant: kind === "delete" ? "destructive" : "outline",
    props: { disabled: detail.busy },
    onPress: interact(Interaction.RequestedAction({ id: user.id, kind })),
  })
    .id(actionTriggerId(kind))
    .attrs({
      "aria-controls": actionDialogId,
      "aria-haspopup": "dialog",
      "aria-expanded":
        detail.actionDialogOpen && detail.action?.kind === kind
          ? "true"
          : "false",
      "aria-label":
        kind === "disable"
          ? `Disable account for ${user.email ?? "this user"}`
          : undefined,
    })
    .children(kind === "delete" ? deleteLabel(user) : "Disable account");

const accountDialog = (h: Html.H<DetailMessage>, detail: Detail) => {
  const { user, action } = detail;
  if (!action) return undefined;
  const deleting = action.kind === "delete";
  const identity = user?.email ?? user?.profile?.name ?? action.id;
  return AlertDialog(h, {
    key: actionDialogId,
    props: {
      config: {
        id: actionDialogId,
        triggerId: actionTriggerId(action.kind),
        open: detail.actionDialogOpen,
        title: deleting ? "Permanently delete account?" : "Disable account?",
        description: deleting
          ? `Permanently delete ${identity} and their data? Their direct conversations will be deleted for both participants, and their messages will be removed from shared channels.`
          : `${identity} will lose access. Their sessions and connected credentials will be revoked.`,
        confirmLabel: deleting ? deleteLabel(user) : "Disable account",
        pendingLabel: deleting ? "Deleting…" : "Disabling…",
        pending: detail.busy,
        disabled: false,
        error: null,
      },
    },
    onEmit: {
      Confirmed: () => interact(Interaction.ConfirmedAction()),
      Dismissed: () => interact(Interaction.DismissedAction()),
      Closed: () => interact(Interaction.ClosedAction()),
    },
  });
};

const permissions = [
  ["canRead", "Read"],
  ["canSendAs", "Send as"],
  ["canManage", "Manage shared mail"],
] as const;

const assignedMailboxesId = "assigned-mailboxes";
const assignMailboxId = "assign-mailbox";
const retryAssignmentsId = "retry-mailbox-assignments";
const assignmentsSection = Html.ref("user-mailbox-assignments", "section");

const restoreAssignmentsFocus = UI.Command.make(
  "RestoreUserMailboxAssignmentsFocus",
  { args: {} },
  () =>
    Effect.gen(function* () {
      const refs = yield* UI.Renderer.Refs;
      const section = yield* refs.lookup(assignmentsSection);
      if (Option.isNone(section)) return;
      const { ownerDocument } = section.value;
      if (ownerDocument.activeElement !== ownerDocument.body) return;
      (
        ownerDocument.getElementById(assignMailboxId) ??
        ownerDocument.getElementById(retryAssignmentsId) ??
        section.value
      ).focus({ preventScroll: true });
    }),
);

const assignmentRows = (
  h: Html.H<DetailMessage>,
  { mailboxes, grants }: MailboxAssignments,
  owner: boolean,
  pending: boolean,
) => {
  const rows = mailboxes.flatMap((mailbox) => {
    const grant = grants.find(({ mailboxId }) => mailboxId === mailbox.id);
    return grant ? [{ mailbox, grant }] : [];
  });
  if (rows.length === 0) return h.p.children("No mailboxes assigned.");

  return h.div
    .class("settings-mail-table-wrapper")
    .attrs({
      role: "region",
      "aria-labelledby": assignedMailboxesId,
      tabindex: "0",
    })
    .children(
      h.table
        .class("settings-mail-table")
        .attr("aria-labelledby", assignedMailboxesId)
        .children(
          h.thead.children(
            h.tr.children(
              h.th.attr("scope", "col").children("Address"),
              permissions.map(([, label]) =>
                h.th.attr("scope", "col").children(label),
              ),
              h.th.attrs({ scope: "col", "aria-label": "Actions" }),
            ),
          ),
          h.tbody.children(
            rows.map(({ mailbox, grant }) => {
              const revokeDisabled = owner && mailbox.signInProtected;
              return h.tr.key(mailbox.id).children(
                h.th
                  .attr("scope", "row")
                  .children(
                    mailbox.address,
                    mailbox.signInProtected &&
                      h.div.children(
                        "Only the owner can read the sign-in mailbox.",
                      ),
                  ),
                permissions.map(([permission, label]) =>
                  h.td.key(permission).children(
                    Checkbox(h, {
                      key: `${mailbox.id}-${permission}`,
                      props: {
                        controlId: `mailbox-${mailbox.id}-${permission}`,
                        label: `${label} for ${mailbox.address}`,
                        hideLabel: true,
                        checked: grant[permission],
                        disabled:
                          (permission === "canRead" &&
                            mailbox.signInProtected) ||
                          (permission === "canSendAs" &&
                            !mailbox.sendAvailable),
                        readOnly: pending,
                        accent: null,
                      },
                      onEmit: ({ checked }) =>
                        interact(
                          Interaction.EditedGrant({
                            grant: { ...grant, [permission]: checked },
                          }),
                        ),
                    }),
                  ),
                ),
                h.td.children(
                  button(h, {
                    variant: "ghost",
                    size: "sm",
                    props: {
                      disabled: pending || revokeDisabled,
                      focusableWhenDisabled: !revokeDisabled,
                    },
                    onPress: interact(
                      Interaction.RevokedGrant({ mailboxId: mailbox.id }),
                    ),
                  })
                    .attr("aria-label", `Revoke ${mailbox.address}`)
                    .children("Revoke"),
                ),
              );
            }),
          ),
        ),
    );
};

const assignmentForm = (
  h: Html.H<DetailMessage>,
  { mailboxes, grants }: MailboxAssignments,
  selected: string,
  pending: boolean,
) => {
  const available = mailboxes.filter(
    ({ id, signInProtected }) =>
      !signInProtected && !grants.some(({ mailboxId }) => mailboxId === id),
  );
  if (available.length === 0) return undefined;
  return h.form
    .class("settings-mailbox-grant-form")
    .on("submit", interact(Interaction.AddedMailbox()), {
      preventDefault: "always",
    })
    .children(
      nativeSelect(h, {
        id: assignMailboxId,
        label: "Mailbox to assign",
        options: [
          { value: "", label: "Choose a mailbox" },
          ...available.map(({ id, address }) => ({
            value: id,
            label: address,
          })),
        ],
        value: selected,
        disabled: pending,
        onChange: (id) => interact(Interaction.ChoseMailbox({ id })),
      }),
      button(h, {
        props: {
          type: "submit",
          disabled: pending || !selected,
          focusableWhenDisabled: true,
        },
      }).children("Assign mailbox"),
    );
};

const assignmentsView = (
  h: Html.H<DetailMessage>,
  {
    assignments,
    assignmentPending,
    assignmentError,
    assignmentStatus,
    mailboxToAdd,
  }: Detail,
  owner: boolean,
) =>
  h.section
    .ref(assignmentsSection)
    .class("settings-section")
    .attrs({ "aria-labelledby": assignedMailboxesId, tabindex: "-1" })
    .children(
      h.h3.id(assignedMailboxesId).children("Assigned mailboxes"),
      alert(
        {
          message: assignmentError,
          severity: "error",
          announcement: "alert",
        },
        h,
      ),
      alert(
        {
          message: assignmentStatus,
          severity: "success",
          announcement: "status",
        },
        h,
      ),
      assignments
        ? [
            assignmentRows(h, assignments, owner, assignmentPending),
            assignmentForm(h, assignments, mailboxToAdd, assignmentPending),
          ]
        : assignmentError
          ? button(h, {
              variant: "outline",
              onPress: interact(Interaction.RetriedAssignments()),
            })
              .id(retryAssignmentsId)
              .children("Retry loading assignments")
          : spinner("Loading mailbox assignments…", h),
      assignments &&
        assignmentPending &&
        spinner("Saving mailbox assignment…", h),
    );

const usersStatusView = (h: Html.H<DetailMessage>, error: string | null) =>
  error
    ? h.div.class("settings-section").children(
        alert(
          { message: error, severity: "error", announcement: "alert" },
          h,
        ),
        h.div.children(
          button(h, {
            variant: "outline",
            onPress: interact(Interaction.Requested()),
          }).children("Retry loading users"),
        ),
      )
    : h.div.class("settings-loading").children(spinner("Loading users…", h));

const UserDetail = Html.component({
  name: "UserDetail",
  props: Schema.Struct(detailElement.properties),
  model: Schema.Void,
  message: DetailMessage,
  events: Events,
}).make({
  init: () => undefined,
  onPropsChange: ({ detail }, previous) => {
    if (!detail || !previous.detail || detail.assignmentPending) return;
    const before = previous.detail.assignments;
    const after = detail.assignments;
    if (
      previous.detail.assignmentPending ||
      (before && after && before.grants.length !== after.grants.length)
    )
      return DetailMessage.RestoreAssignmentsFocus();
  },
  update: {
    Interacted: ($, event) => $.emit(event),
    RestoreAssignmentsFocus: ($) =>
      $.run(UI.Command.asNoop(restoreAssignmentsFocus.make({}))),
  },
  view: (h) => {
    const { detail } = h.props;
    if (!detail) return h.div;
    const { user } = detail;
    const owner = user?.id === instanceOwnerId;
    return h.div.class("settings-content").children(
      user
        ? [
            h.section
              .class("settings-section")
              .attr("aria-labelledby", "selected-user")
              .children(
                h.h2
                  .id("selected-user")
                  .children(user.email ?? "No sign-in email"),
                h.div
                  .class("settings-user-detail-header")
                  .children(
                    h.p.children(UserDirectory.userStatus(user)),
                    user.canDisable &&
                      actionTrigger(h, detail, user, "disable"),
                    !owner && actionTrigger(h, detail, user, "delete"),
                  ),
                alert(
                  {
                    message: detail.error,
                    severity: "error",
                    announcement: "alert",
                  },
                  h,
                ),
                alert(
                  {
                    message: detail.status,
                    severity: "success",
                    announcement: "status",
                  },
                  h,
                ),
              ),
            !user.deleting && assignmentsView(h, detail, owner),
          ]
        : detail.usersLoaded
          ? h.p.children("Account not found.")
          : !detail.listVisible && usersStatusView(h, detail.loadError),
      accountDialog(h, detail),
    );
  },
});

export const register = () => {
  if (customElements.get(detailElement.tag)) return;
  BrowserHost.defineElement(detailElement.tag, UserDetail, {
    props: { detail: null },
  }).pipe(Layer.launch, Effect.runFork);
};

export const detailView = Submodel.defineView<Model, Message>((model, h) => {
  const host = detailElement.withMessage(h);
  return h.article(
    [
      h.Key(model.selectedId ?? ""),
      h.Class("workspace-detail settings-user-detail"),
      h.AriaLabel("User details"),
      h.Tabindex(-1),
      h.OnMount(FocusOpenedDetail()),
    ],
    [
      host([
        host.Detail({
          user: selectedUser(model) ?? null,
          usersLoaded: model.users !== null,
          listVisible: isListVisible(model),
          loadError: model.loadError,
          action: model.action,
          actionDialogOpen: model.actionDialogOpen,
          busy: model.request !== null,
          error: model.error,
          status: model.status,
          assignments: model.assignments,
          assignmentPending: model.assignmentRequest !== null,
          assignmentError: model.assignmentError,
          assignmentStatus: model.assignmentStatus,
          mailboxToAdd: model.mailboxToAdd,
        }),
        host.OnInteracted(({ interaction }) => interaction),
      ]),
    ],
  );
});
