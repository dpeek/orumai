import {
  alert,
  button,
  Dialog,
  field,
  input,
  item,
  ItemActionMenu,
  itemGroup,
  mailIconPaths,
  outlineIcon,
  spinner,
  trashIconPaths,
} from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import { Command, Render, Submodel, Update } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import {
  InvitationId,
  invitationsPath,
  PendingInvitations,
  resendInvitationPath,
  withdrawInvitationPath,
} from "./account-invitation-contract.ts";
import { adminRequest } from "./admin-settings-client.ts";

const menuId = "pending-invitation-actions";
const pendingHeadingId = "pending-invitations";
const menu = ItemActionMenu.create<"Resend" | "Withdraw">();

export const Model = Schema.Struct({
  invitations: Schema.NullOr(PendingInvitations),
  menu: ItemActionMenu.Model,
  dialog: Dialog.Model,
  withdrawingId: Schema.NullOr(InvitationId),
  request: Schema.NullOr(Schema.String),
  email: Schema.String,
  error: Schema.NullOr(Schema.String),
  loadError: Schema.NullOr(Schema.String),
  status: Schema.NullOr(Schema.String),
});
type Model = typeof Model.Type;

export const initial: Model = {
  invitations: null,
  menu: ItemActionMenu.init(menuId),
  dialog: Dialog.init({ id: "withdraw-invitation" }),
  withdrawingId: null,
  request: null,
  email: "",
  error: null,
  loadError: null,
  status: null,
};

const Action = defineMessageUnion({
  Send: { email: Schema.String },
  Resend: { id: InvitationId },
  Withdraw: { id: InvitationId },
});
type Action = typeof Action.Type;

export const Message = defineMessageUnion({
  Requested: {},
  ChangedEmail: { email: Schema.String },
  Submitted: {},
  GotMenu: { message: ItemActionMenu.Message },
  GotDialog: { message: Dialog.Message },
  ConfirmedWithdrawal: {},
  ClosedWithdrawal: { focusId: Schema.NullOr(InvitationId) },
  Loaded: {
    request: Schema.String,
    invitations: Schema.NullOr(PendingInvitations),
    error: Schema.NullOr(Schema.String),
    action: Schema.NullOr(Action),
  },
  Finished: {
    request: Schema.String,
    action: Action,
    error: Schema.NullOr(Schema.String),
  },
  Focused: {},
});
type Message = typeof Message.Type;

const load = Command.define("LoadAccountInvitations", {
  args: { request: Schema.String, action: Schema.NullOr(Action) },
  messages: [Message.Loaded],
  execute: ({ request, action }) =>
    adminRequest(
      invitationsPath,
      "Could not load invitations. Try again.",
      async (response) =>
        Schema.decodeUnknownSync(PendingInvitations)(await response.json()),
    ).pipe(
      Effect.match({
        onSuccess: (invitations) =>
          Message.Loaded({ request, invitations, error: null, action }),
        onFailure: (error) =>
          Message.Loaded({ request, invitations: null, error, action }),
      }),
    ),
});

const mutationFor = Action.match<
  readonly [string, { method: "POST" | "DELETE"; body?: object }, string]
>({
  Send: ({ email }) => [
    invitationsPath,
    { method: "POST", body: { email } },
    "Could not send the invitation. Try again.",
  ],
  Resend: ({ id }) => [
    resendInvitationPath(id),
    { method: "POST" },
    "Could not resend the invitation. Try again.",
  ],
  Withdraw: ({ id }) => [
    withdrawInvitationPath(id),
    { method: "DELETE" },
    "Could not withdraw the invitation. Try again.",
  ],
});

const save = Command.define("ChangeAccountInvitation", {
  args: { request: Schema.String, action: Action },
  messages: [Message.Finished],
  execute: ({ request, action }) => {
    const [path, mutation, fallback] = mutationFor(action);
    return adminRequest(path, fallback, async () => null, mutation).pipe(
      Effect.match({
        onSuccess: () => Message.Finished({ request, action, error: null }),
        onFailure: (error) => Message.Finished({ request, action, error }),
      }),
    );
  },
});

const focusInvitation = Command.define("FocusPendingInvitation", {
  args: { id: Schema.NullOr(InvitationId), recover: Schema.Boolean },
  messages: [Message.Focused],
  execute: ({ id, recover }) =>
    Render.afterCommit.pipe(
      Effect.andThen(
        Effect.sync(() => {
          if (!recover || document.activeElement === document.body) {
            document
              .getElementById(
                id ? ItemActionMenu.triggerId(menuId, id) : pendingHeadingId,
              )
              ?.focus({ preventScroll: id === null });
          }
          return Message.Focused();
        }),
      ),
    ),
});

const toMenu = (message: ItemActionMenu.Message) =>
  Message.GotMenu({ message });
const toDialog = (message: typeof Dialog.Message.Type) =>
  Message.GotDialog({ message });

const foldDialog = Update.foldChild({
  update: Dialog.update,
  read: (model: Model) => Option.some(model.dialog),
  write: (model, dialog) => ({ ...model, dialog }),
  toParentMessage: toDialog,
  foldOutMessage: () => (model) => ({ model }),
});

const closeWithdrawal = (
  model: Model,
  focusId: typeof InvitationId.Type | null,
): Update.Return<Model, Message> => {
  const result = Dialog.close(model.dialog);
  return {
    model: { ...model, dialog: result.model, withdrawingId: null },
    commands: Command.mapMessages(result.commands, (message) =>
      message._tag === "CompletedCloseDialog"
        ? Message.ClosedWithdrawal({ focusId })
        : toDialog(message),
    ),
  };
};

const reload = (model: Model, action: Action | null = null) => {
  const request = crypto.randomUUID();
  return {
    model: { ...model, request, loadError: null },
    commands: [load({ request, action })],
  };
};

const submit = (
  model: Model,
  action: Action,
): Update.Return<Model, Message> => {
  const request = crypto.randomUUID();
  return {
    model: { ...model, request, error: null, status: null },
    commands: [save({ request, action })],
  };
};

const statusFor = {
  Send: "Invitation sent.",
  Resend: "Invitation resent.",
  Withdraw: "Invitation withdrawn.",
} satisfies Record<Action["_tag"], string>;

export const update = (
  model: Model,
  message: Message,
): Update.Return<Model, Message> => {
  if ("request" in message && message.request !== model.request)
    return { model };
  return Message.match<Update.Return<Model, Message>>(message, {
    Requested: () => (model.request ? { model } : reload(model)),
    ChangedEmail: ({ email }) => ({ model: { ...model, email } }),
    Submitted: () => {
      if (model.request || model.dialog.isOpen) return { model };
      if (!model.email.trim())
        return {
          model: {
            ...model,
            error: "Enter a valid email address.",
            status: null,
          },
        };
      return submit(model, Action.Send({ email: model.email }));
    },
    GotMenu: ({ message }) => {
      const invitation =
        "key" in message
          ? model.invitations?.find(({ id }) => id === message.key)
          : undefined;
      if ("key" in message && !invitation) return { model };
      const result = menu.update(model.menu, message);
      // A tap outside can blur the menu before the backdrop receives its click.
      const lostFocus =
        invitation &&
        message._tag === "GotMenu" &&
        message.message._tag === "BlurredItems" &&
        model.menu.row?.menu.isOpen &&
        !result.model.row?.menu.isOpen;
      return Update.combine({ ...model, menu: result.model }, [
        (current) => ({
          model: current,
          commands: [
            ...Command.mapMessages(result.commands, toMenu),
            ...(lostFocus
              ? [focusInvitation({ id: invitation.id, recover: true })]
              : []),
          ],
        }),
        (current) => {
          const selected = result.outMessage;
          if (
            !selected ||
            !invitation ||
            current.request ||
            current.dialog.isOpen
          )
            return { model: current };
          const { id } = invitation;
          return selected.action === "Resend"
            ? submit(current, Action.Resend({ id }))
            : foldDialog(
                { ...current, withdrawingId: id, error: null },
                Dialog.Message.RequestedOpen(),
              );
        },
      ]);
    },
    GotDialog: ({ message }) => {
      switch (message._tag) {
        case "RequestedClose":
          return model.request
            ? { model }
            : closeWithdrawal({ ...model, error: null }, model.withdrawingId);
        case "Unmounted":
        case "FailedShowDialog":
        case "FailedAcquireResources":
          return foldDialog({ ...model, withdrawingId: null }, message);
        default:
          return foldDialog(model, message);
      }
    },
    ConfirmedWithdrawal: () =>
      model.request || !model.dialog.isOpen || !model.withdrawingId
        ? { model }
        : submit(model, Action.Withdraw({ id: model.withdrawingId })),
    ClosedWithdrawal: ({ focusId }) => ({
      model,
      commands: [focusInvitation({ id: focusId, recover: false })],
    }),
    Loaded: ({ invitations, error, action }) => {
      const next: Model = {
        ...model,
        invitations,
        request: null,
        loadError: error,
        menu: invitations?.some(({ id }) => id === model.menu.row?.key)
          ? model.menu
          : ItemActionMenu.init(menuId),
      };
      if (action?._tag === "Resend") {
        // Resending replaces the invitation with a new ID for the same address.
        const email = model.invitations?.find(
          ({ id }) => id === action.id,
        )?.email;
        const replacement = invitations?.find((entry) => entry.email === email);
        if (replacement && replacement.id !== action.id)
          return {
            model: next,
            commands: [focusInvitation({ id: replacement.id, recover: true })],
          };
      }
      if (action?._tag === "Withdraw" && model.dialog.isOpen) {
        const previous = model.invitations ?? [];
        const index = previous.findIndex(({ id }) => id === action.id);
        const survives = (id: typeof InvitationId.Type) =>
          invitations?.some((entry) => entry.id === id);
        if (survives(action.id) && model.error) return { model: next };
        const neighbor = [
          ...previous.slice(index + 1),
          ...previous.slice(0, index).reverse(),
        ].find(({ id }) => survives(id));
        return closeWithdrawal(
          next,
          neighbor?.id ?? invitations?.[0]?.id ?? null,
        );
      }
      return { model: next };
    },
    Finished: ({ action, error }) =>
      reload(
        {
          ...model,
          email: !error && action._tag === "Send" ? "" : model.email,
          error,
          status: error ? null : statusFor[action._tag],
        },
        action,
      ),
    Focused: () => ({ model }),
  });
};

const expiryFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

const invitationRow = (
  { id, email, expiresAt }: (typeof PendingInvitations.Type)[number],
  model: Model,
  h: HtmlBuilder<Message>,
) =>
  item(
    {
      key: id,
      title: email,
      description: h.span(
        [],
        [
          "Expires ",
          h.time(
            [h.Datetime(new Date(expiresAt).toISOString())],
            [expiryFormat.format(expiresAt)],
          ),
        ],
      ),
      action: menu.view(
        {
          model: model.menu,
          rowKey: id,
          label: `Invitation actions for ${email}`,
          alwaysShowTrigger: true,
          disabled: model.request !== null,
          items: [
            {
              action: "Resend",
              label: "Resend",
              icon: outlineIcon(h, mailIconPaths),
            },
            {
              action: "Withdraw",
              label: "Withdraw",
              icon: outlineIcon(h, trashIconPaths),
              destructive: true,
            },
          ],
          toParentMessage: toMenu,
        },
        h,
      ),
    },
    h,
  );

const withdrawalDialog = (model: Model, h: HtmlBuilder<Message>) => {
  const invitation = model.invitations?.find(
    ({ id }) => id === model.withdrawingId,
  );
  const pending = model.request !== null;
  return Dialog.view(
    {
      model: model.dialog,
      title: "Withdraw invitation?",
      alertDescription: `The invitation link for ${invitation?.email ?? "this recipient"} will become invalid.`,
      toParentMessage: toDialog,
      content: (initialFocus) =>
        h.div(
          [],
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
                    disabled: pending,
                    attributes: initialFocus,
                    onClick: toDialog(Dialog.Message.RequestedClose()),
                    children: ["Cancel"],
                  },
                  h,
                ),
                button(
                  {
                    variant: "destructive",
                    disabled: pending,
                    focusableWhenDisabled: true,
                    attributes: [h.AriaBusy(pending)],
                    onClick: Message.ConfirmedWithdrawal(),
                    children: [
                      pending ? "Withdrawing…" : "Withdraw invitation",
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
  );
};

export const view = Submodel.defineView<Model, Message>((model, h) =>
  h.div(
    [h.Class("settings-invitation-sections")],
    [
      h.section(
        [h.Class("settings-section"), h.AriaLabelledBy("invite-user")],
        [
          h.h2([h.Id("invite-user")], ["Invite a user"]),
          h.p(
            [],
            [
              "The recipient has 24 hours to verify their email and set a password. Sending another invitation replaces their previous unused link.",
            ],
          ),
          h.form(
            [
              h.Class("settings-invitation-form"),
              h.OnSubmit(Message.Submitted()),
            ],
            [
              field(
                "Email address",
                input(
                  [
                    h.Id("invitation-email"),
                    h.Name("email"),
                    h.Type("email"),
                    h.Autocomplete("off"),
                    h.Maxlength(320),
                    h.Required(true),
                    h.Readonly(model.request !== null),
                    h.Value(model.email),
                    h.OnInput((email) => Message.ChangedEmail({ email })),
                  ],
                  h,
                ),
                h,
              ),
              button(
                {
                  type: "submit",
                  disabled: model.request !== null,
                  focusableWhenDisabled: true,
                  children: ["Send invitation"],
                },
                h,
              ),
            ],
          ),
          alert(
            {
              message: model.dialog.isOpen ? null : model.error,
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
      h.section(
        [h.Class("settings-section"), h.AriaLabelledBy(pendingHeadingId)],
        [
          h.h2(
            [h.Id(pendingHeadingId), h.Tabindex(-1)],
            ["Pending invitations"],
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
                        children: ["Retry loading invitations"],
                      },
                      h,
                    ),
                  ],
                ),
              ]
            : !model.invitations
              ? [
                  h.div(
                    [h.Class("settings-loading")],
                    [spinner("Loading invitations…", h)],
                  ),
                ]
              : model.invitations.length === 0
                ? [h.p([], ["No pending invitations."])]
                : [
                    itemGroup(
                      model.invitations.map((invitation) =>
                        invitationRow(invitation, model, h),
                      ),
                      h,
                    ),
                  ]),
        ],
      ),
      withdrawalDialog(model, h),
    ],
  ),
);
