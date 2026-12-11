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
  PendingInvitationConflict,
  PendingInvitations,
  resendInvitationPath,
  withdrawInvitationPath,
} from "./account-invitation-contract.ts";
import { adminRequest } from "./admin-settings-client.ts";

const menuId = "pending-invitation-actions";
const pendingHeadingId = "pending-invitations";
const emailInputId = "invitation-email";
const sendButtonId = "send-invitation";
const menu = ItemActionMenu.create<"Resend" | "Withdraw">();
const rowTriggerId = (id: typeof InvitationId.Type) =>
  ItemActionMenu.triggerId(menuId, id);

const Confirmation = Schema.Struct({
  kind: Schema.Literals(["Resend", "Withdraw"]),
  id: InvitationId,
  email: Schema.String,
  cancelFocusId: Schema.String,
});

export const Model = Schema.Struct({
  invitations: Schema.NullOr(PendingInvitations),
  menu: ItemActionMenu.Model,
  dialog: Dialog.Model,
  confirmation: Schema.NullOr(Confirmation),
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
  dialog: Dialog.init({ id: "confirm-invitation" }),
  confirmation: null,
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

const ActionResult = Schema.Struct({
  action: Action,
  error: Schema.NullOr(Schema.String),
  duplicate: Schema.NullOr(
    Schema.Struct({ email: Schema.String, cancelFocusId: Schema.String }),
  ),
});

export const Message = defineMessageUnion({
  Requested: {},
  ChangedEmail: { email: Schema.String },
  Submitted: {},
  GotMenu: { message: ItemActionMenu.Message },
  GotDialog: { message: Dialog.Message },
  Confirmed: {},
  ClosedConfirmation: { focusId: Schema.String },
  Loaded: {
    request: Schema.String,
    invitations: Schema.NullOr(PendingInvitations),
    error: Schema.NullOr(Schema.String),
    result: Schema.NullOr(ActionResult),
  },
  Finished: {
    request: Schema.String,
    result: ActionResult,
  },
  Focused: {},
});
type Message = typeof Message.Type;

const load = Command.define("LoadAccountInvitations", {
  args: { request: Schema.String, result: Schema.NullOr(ActionResult) },
  messages: [Message.Loaded],
  execute: ({ request, result }) =>
    adminRequest(
      invitationsPath,
      "Could not load invitations. Try again.",
      async (response) =>
        Schema.decodeUnknownSync(PendingInvitations)(await response.json()),
    ).pipe(
      Effect.match({
        onSuccess: (invitations) =>
          Message.Loaded({ request, invitations, error: null, result }),
        onFailure: (error) =>
          Message.Loaded({ request, invitations: null, error, result }),
      }),
    ),
});

const mutationFor = Action.match<
  readonly [string, { method: "POST" | "DELETE"; body?: object }, string]
>({
  Send: ({ email }) => [
    invitationsPath,
    { method: "POST", body: { email, createOnly: true } },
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
    const cancelFocusId =
      document.activeElement?.id === emailInputId ? emailInputId : sendButtonId;
    return adminRequest<typeof PendingInvitationConflict.Type | null>(
      path,
      fallback,
      async () => null,
      {
        ...mutation,
        recoverConflict: (body) =>
          Schema.is(PendingInvitationConflict)(body) ? body : undefined,
      },
    ).pipe(
      Effect.match({
        onSuccess: (conflict) =>
          Message.Finished({
            request,
            result: {
              action,
              error: null,
              duplicate: conflict
                ? { email: conflict.email, cancelFocusId }
                : null,
            },
          }),
        onFailure: (error) =>
          Message.Finished({
            request,
            result: { action, error, duplicate: null },
          }),
      }),
    );
  },
});

const focusInvitation = Command.define("FocusPendingInvitation", {
  args: { id: Schema.String, recover: Schema.Boolean },
  messages: [Message.Focused],
  execute: ({ id, recover }) =>
    Render.afterCommit.pipe(
      Effect.andThen(
        Effect.sync(() => {
          if (!recover || document.activeElement === document.body) {
            document
              .getElementById(id)
              ?.focus({ preventScroll: id === pendingHeadingId });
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

const confirm = (model: Model, confirmation: typeof Confirmation.Type) =>
  foldDialog(
    { ...model, confirmation, error: null, status: null },
    Dialog.Message.RequestedOpen(),
  );

const closeConfirmation = (
  model: Model,
  focusId: string,
): Update.Return<Model, Message> => {
  const result = Dialog.close(model.dialog);
  return {
    model: { ...model, dialog: result.model, confirmation: null },
    commands: Command.mapMessages(result.commands, (message) =>
      message._tag === "CompletedCloseDialog"
        ? Message.ClosedConfirmation({ focusId })
        : toDialog(message),
    ),
  };
};

const reload = (
  model: Model,
  result: typeof ActionResult.Type | null = null,
) => {
  const request = crypto.randomUUID();
  return {
    model: { ...model, request, loadError: null },
    commands: [load({ request, result })],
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
        message.message._tag === "Closed" &&
        message.message.focusLeft &&
        model.menu.row?.menu.isOpen &&
        !result.model.row?.menu.isOpen;
      return Update.combine<Model, Message>({ ...model, menu: result.model }, [
        (current) => ({
          model: current,
          commands: [
            ...Command.mapMessages(result.commands, toMenu),
            ...(lostFocus
              ? [
                  focusInvitation({
                    id: rowTriggerId(invitation.id),
                    recover: true,
                  }),
                ]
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
          return confirm(current, {
            kind: selected.action,
            id: invitation.id,
            email: invitation.email,
            cancelFocusId: rowTriggerId(invitation.id),
          });
        },
      ]);
    },
    GotDialog: ({ message }) => {
      switch (message._tag) {
        case "RequestedClose":
          return model.request || !model.confirmation
            ? { model }
            : closeConfirmation(
                { ...model, error: null },
                model.confirmation.cancelFocusId,
              );
        case "Unmounted":
        case "FailedShowDialog":
        case "FailedAcquireResources":
          return foldDialog({ ...model, confirmation: null }, message);
        default:
          return foldDialog(model, message);
      }
    },
    Confirmed: () => {
      const confirmation = model.confirmation;
      if (model.request || !model.dialog.isOpen || !confirmation)
        return { model };
      return submit(model, Action[confirmation.kind]({ id: confirmation.id }));
    },
    ClosedConfirmation: ({ focusId }) => ({
      model,
      commands: [focusInvitation({ id: focusId, recover: false })],
    }),
    Loaded: ({ invitations, error, result }) => {
      const next: Model = {
        ...model,
        invitations,
        request: null,
        loadError: error,
        menu: invitations?.some(({ id }) => id === model.menu.row?.key)
          ? model.menu
          : ItemActionMenu.init(menuId),
      };
      if (result?.duplicate) {
        const { email, cancelFocusId } = result.duplicate;
        const invitation = invitations?.find((entry) => entry.email === email);
        return invitation
          ? confirm(next, {
              kind: "Resend",
              id: invitation.id,
              email,
              cancelFocusId,
            })
          : {
              model: {
                ...next,
                error: error
                  ? null
                  : "The pending invitation changed. Review the refreshed list before sending again.",
              },
            };
      }
      const action = result?.action;
      const confirmation = model.confirmation;
      if (!confirmation || !model.dialog.isOpen) return { model: next };
      if (action?._tag === "Resend") {
        const current = invitations?.find(
          (entry) => entry.email === confirmation.email,
        );
        if (model.error && current?.id === action.id) return { model: next };
        return closeConfirmation(
          next,
          current ? rowTriggerId(current.id) : pendingHeadingId,
        );
      }
      if (action?._tag === "Withdraw") {
        const previous = model.invitations ?? [];
        const index = previous.findIndex(({ id }) => id === action.id);
        const survives = (id: typeof InvitationId.Type) =>
          invitations?.some((entry) => entry.id === id);
        if (survives(action.id) && model.error) return { model: next };
        const neighbor = [
          ...previous.slice(index + 1),
          ...previous.slice(0, index).reverse(),
        ].find(({ id }) => survives(id));
        const focus = neighbor ?? invitations?.[0];
        return closeConfirmation(
          next,
          focus ? rowTriggerId(focus.id) : pendingHeadingId,
        );
      }
      return { model: next };
    },
    Finished: ({ result }) => {
      const { action, error, duplicate } = result;
      const cancelFocusId = model.confirmation?.cancelFocusId;
      const submittedForm =
        action._tag === "Send" ||
        cancelFocusId === emailInputId ||
        cancelFocusId === sendButtonId;
      return reload(
        {
          ...model,
          email: !error && !duplicate && submittedForm ? "" : model.email,
          error,
          status: error || duplicate ? null : statusFor[action._tag],
        },
        result,
      );
    },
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
              iconPaths: mailIconPaths,
            },
            {
              action: "Withdraw",
              label: "Withdraw",
              iconPaths: trashIconPaths,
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

const confirmationDialog = (model: Model, h: HtmlBuilder<Message>) => {
  const resend = model.confirmation?.kind === "Resend";
  const recipient = model.confirmation?.email ?? "this recipient";
  const pending = model.request !== null;
  return Dialog.view(
    {
      model: model.dialog,
      title: resend ? "Resend invitation?" : "Withdraw invitation?",
      alertDescription: resend
        ? `The current invitation link for ${recipient} will become invalid.`
        : `The invitation link for ${recipient} will become invalid.`,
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
                    variant: resend ? "primary" : "destructive",
                    disabled: pending,
                    focusableWhenDisabled: true,
                    attributes: [h.AriaBusy(pending)],
                    onClick: Message.Confirmed(),
                    children: [
                      resend
                        ? pending
                          ? "Resending…"
                          : "Resend invitation"
                        : pending
                          ? "Withdrawing…"
                          : "Withdraw invitation",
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
                    h.Id(emailInputId),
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
                  attributes: [h.Id(sendButtonId)],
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
      confirmationDialog(model, h),
    ],
  ),
);
