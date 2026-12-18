import { ellipsisIconPaths, mailIconPaths, trashIconPaths } from "@orumai/ui";
import {
  alert,
  AlertDialog,
  button,
  DropdownMenu,
  field,
  inputClassName,
  item,
  itemGroup,
  spinner,
} from "@orumai/ui/effect";
import { Effect, Layer, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { BrowserHost, Html } from "effect/ui/html";
import { CustomElement } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import {
  InvitationId,
  invitationsPath,
  PendingInvitationConflict,
  PendingInvitations,
  resendInvitationPath,
  withdrawInvitationPath,
} from "./account-invitation-contract.ts";
import { adminRequest } from "./admin-settings-client.ts";

const element = CustomElement.define({
  tag: "orumai-invitation-settings",
  properties: {},
  events: {},
});
const dialogId = "confirm-invitation";
const pendingHeadingId = "pending-invitations";
const emailInputId = "invitation-email";
const sendButtonId = "send-invitation";
const menuId = (id: string) => `pending-invitation-actions-${id}`;
const rowTriggerId = (id: string) => `${menuId(id)}-button`;

const ConfirmationKind = Schema.Literals(["Resend", "Withdraw"]);
const isConfirmationKind = Schema.is(ConfirmationKind);
const Confirmation = Schema.Struct({
  kind: ConfirmationKind,
  id: InvitationId,
  email: Schema.String,
  triggerId: Schema.String,
});

const Model = Schema.Struct({
  invitations: Schema.NullOr(PendingInvitations),
  confirmation: Schema.NullOr(Confirmation),
  closeFocusId: Schema.NullOr(Schema.String),
  busy: Schema.Boolean,
  email: Schema.String,
  error: Schema.NullOr(Schema.String),
  loadError: Schema.NullOr(Schema.String),
  status: Schema.NullOr(Schema.String),
});
type Model = typeof Model.Type;

const Action = UiSchema.TaggedEnum({
  Send: { email: Schema.String },
  Resend: { id: InvitationId },
  Withdraw: { id: InvitationId },
});
type Action = typeof Action.Type;

const listResult = {
  invitations: Schema.NullOr(PendingInvitations),
  loadError: Schema.NullOr(Schema.String),
};

const Message = UiSchema.TaggedEnum({
  RequestedRetry: {},
  ChangedEmail: { email: Schema.String },
  Submitted: {},
  PickedAction: { id: InvitationId, kind: ConfirmationKind },
  Dismissed: {},
  Confirmed: {},
  Closed: {},
  Loaded: listResult,
  Changed: {
    ...listResult,
    action: Action,
    error: Schema.NullOr(Schema.String),
    duplicate: Schema.NullOr(
      Schema.Struct({ email: Schema.String, triggerId: Schema.String }),
    ),
  },
});
type Message = typeof Message.Type;

const loadInvitations = adminRequest(
  invitationsPath,
  "Could not load invitations. Try again.",
  async (response) =>
    Schema.decodeUnknownSync(PendingInvitations)(await response.json()),
).pipe(
  Effect.match({
    onSuccess: (invitations) => ({ invitations, loadError: null }),
    onFailure: (loadError) => ({ invitations: null, loadError }),
  }),
);

const LoadInvitations = Command.make("LoadAccountInvitations", {}, () =>
  Effect.map(loadInvitations, Message.Loaded),
);

const mutationFor = Action.match({
  Send: ({ email }) =>
    [
      invitationsPath,
      { method: "POST", body: { email, createOnly: true } },
      "Could not send the invitation. Try again.",
    ] as const,
  Resend: ({ id }) =>
    [
      resendInvitationPath(id),
      { method: "POST" },
      "Could not resend the invitation. Try again.",
    ] as const,
  Withdraw: ({ id }) =>
    [
      withdrawInvitationPath(id),
      { method: "DELETE" },
      "Could not withdraw the invitation. Try again.",
    ] as const,
});

const ChangeInvitation = Command.make(
  "ChangeAccountInvitation",
  { args: { action: Action } },
  ({ action }) =>
    Effect.gen(function* () {
      const triggerId =
        document.activeElement?.id === emailInputId
          ? emailInputId
          : sendButtonId;
      const [path, mutation, fallback] = mutationFor(action);
      const result = yield* adminRequest<
        typeof PendingInvitationConflict.Type | null
      >(path, fallback, async () => null, {
        ...mutation,
        recoverConflict: (body) =>
          Schema.is(PendingInvitationConflict)(body) ? body : undefined,
      }).pipe(
        // Finish a submitted mutation if the user navigates away from Settings.
        Effect.uninterruptible,
        Effect.match({
          onSuccess: (conflict) => ({
            error: null,
            duplicate: conflict ? { email: conflict.email, triggerId } : null,
          }),
          onFailure: (error) => ({ error, duplicate: null }),
        }),
      );
      const list = yield* loadInvitations;
      return Message.Changed({ action, ...result, ...list });
    }),
);

const FocusInvitation = Command.make(
  "FocusPendingInvitation",
  { args: { id: Schema.String } },
  ({ id }) =>
    Effect.sync(() =>
      document
        .getElementById(id)
        ?.focus({ preventScroll: id === pendingHeadingId }),
    ),
);

const statusFor = {
  Send: "Invitation sent.",
  Resend: "Invitation resent.",
  Withdraw: "Invitation withdrawn.",
} satisfies Record<Action["_tag"], string>;

const openConfirmation = (
  model: Model,
  confirmation: typeof Confirmation.Type,
): Model => ({
  ...model,
  confirmation,
  closeFocusId: null,
  error: null,
  status: null,
});

const afterChange = (
  model: Model,
  {
    action,
    error,
    duplicate,
    invitations,
    loadError,
  }: typeof Message.cases.Changed.Type,
): Model => {
  const { confirmation } = model;
  const triggerId = confirmation?.triggerId;
  const submittedForm =
    action._tag === "Send" ||
    triggerId === emailInputId ||
    triggerId === sendButtonId;
  const next: Model = {
    ...model,
    invitations,
    loadError,
    busy: false,
    email: !error && !duplicate && submittedForm ? "" : model.email,
    error,
    status: error || duplicate ? null : statusFor[action._tag],
  };

  if (duplicate) {
    const invitation = invitations?.find(
      ({ email }) => email === duplicate.email,
    );
    return invitation
      ? openConfirmation(next, {
          kind: "Resend",
          id: invitation.id,
          ...duplicate,
        })
      : {
          ...next,
          error: loadError
            ? null
            : "The pending invitation changed. Review the refreshed list before sending again.",
        };
  }

  if (!confirmation || action._tag === "Send") return next;
  if (action._tag === "Resend") {
    const current = invitations?.find(
      ({ email }) => email === confirmation.email,
    );
    if (error && current?.id === action.id) return next;
    return {
      ...next,
      closeFocusId: current ? rowTriggerId(current.id) : pendingHeadingId,
    };
  }

  const previous = model.invitations ?? [];
  const index = previous.findIndex(({ id }) => id === action.id);
  const survives = (id: string) =>
    invitations?.some((entry) => entry.id === id);
  if (error && survives(action.id)) return next;
  const neighbor =
    [...previous.slice(index + 1), ...previous.slice(0, index).reverse()].find(
      ({ id }) => survives(id),
    ) ?? invitations?.[0];
  return {
    ...next,
    closeFocusId: neighbor ? rowTriggerId(neighbor.id) : pendingHeadingId,
  };
};

const expiryFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

const invitationRow = (
  h: Html.H<Message>,
  { id, email, expiresAt }: (typeof PendingInvitations.Type)[number],
  busy: boolean,
) => {
  const label = `Invitation actions for ${email}`;
  return item(
    {
      key: id,
      title: email,
      description: h.span(
        "Expires ",
        h.time
          .attr("datetime", new Date(expiresAt).toISOString())
          .children(expiryFormat.format(expiresAt)),
      ),
      action: DropdownMenu(h, {
        key: id,
        props: {
          menuId: menuId(id),
          label,
          triggers: [
            { id: rowTriggerId(id), label, iconPaths: ellipsisIconPaths },
          ],
          contextLabel: null,
          rowLinkId: null,
          hideRowTrigger: false,
          open: null,
          triggerSize: "icon",
          content: {
            options: { align: "end", disabled: busy },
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
          },
        },
        onEmit: {
          Picked: ({ action }) =>
            isConfirmationKind(action)
              ? Message.PickedAction({ id, kind: action })
              : undefined,
          Opened: () => undefined,
          Closed: () => undefined,
          Submenu: () => undefined,
        },
      }),
    },
    h,
  );
};

const confirmationDialog = (
  h: Html.H<Message>,
  confirmation: typeof Confirmation.Type,
  { closeFocusId, busy, error }: Model,
) => {
  const resend = confirmation.kind === "Resend";
  const open = closeFocusId === null;
  return AlertDialog(h, {
    key: dialogId,
    props: {
      config: {
        id: dialogId,
        triggerId: confirmation.triggerId,
        open,
        title: resend ? "Resend invitation?" : "Withdraw invitation?",
        description: resend
          ? `The current invitation link for ${confirmation.email} will become invalid.`
          : `The invitation link for ${confirmation.email} will become invalid.`,
        confirmLabel: resend ? "Resend invitation" : "Withdraw invitation",
        confirmVariant: resend ? "primary" : "destructive",
        pendingLabel: resend ? "Resending…" : "Withdrawing…",
        pending: busy,
        disabled: false,
        error: open ? error : null,
      },
    },
    onEmit: {
      Confirmed: () => Message.Confirmed(),
      Dismissed: () => Message.Dismissed(),
      Closed: () => Message.Closed(),
    },
  });
};

const InvitationSettings = Html.component({
  name: "InvitationSettings",
  model: Model,
  message: Message,
}).make({
  init: ($) =>
    $.set({
      invitations: null,
      confirmation: null,
      closeFocusId: null,
      busy: true,
      email: "",
      error: null,
      loadError: null,
      status: null,
    }).run(LoadInvitations.make()),
  update: {
    RequestedRetry: ($) =>
      $.model.busy
        ? $.model
        : $.evolve({ busy: true, loadError: null }).run(LoadInvitations.make()),
    Loaded: ($, { invitations, loadError }) =>
      $.evolve({ invitations, loadError, busy: false }),
    ChangedEmail: ($, { email }) => $.evolve({ email }),
    Submitted: ($) => {
      const { busy, confirmation, email } = $.model;
      if (busy || confirmation) return $.model;
      if (!email.trim())
        return $.evolve({
          error: "Enter a valid email address.",
          status: null,
        });
      return $.evolve({ busy: true, error: null, status: null }).run(
        ChangeInvitation.make({ action: Action.Send({ email }) }),
      );
    },
    PickedAction: ($, { id, kind }) => {
      if ($.model.busy || $.model.confirmation) return $.model;
      const invitation = $.model.invitations?.find((entry) => entry.id === id);
      return invitation
        ? openConfirmation($.model, {
            kind,
            id,
            email: invitation.email,
            triggerId: rowTriggerId(id),
          })
        : $.model;
    },
    Dismissed: ($) => {
      const { busy, confirmation, closeFocusId } = $.model;
      return busy || !confirmation || closeFocusId
        ? $.model
        : $.evolve({ closeFocusId: confirmation.triggerId, error: null });
    },
    Confirmed: ($) => {
      const { busy, confirmation, closeFocusId } = $.model;
      if (busy || !confirmation || closeFocusId) return $.model;
      return $.evolve({ busy: true, error: null, status: null }).run(
        ChangeInvitation.make({
          action: Action[confirmation.kind]({ id: confirmation.id }),
        }),
      );
    },
    Closed: ($) => {
      const { closeFocusId } = $.model;
      return closeFocusId
        ? $.evolve({ confirmation: null, closeFocusId: null }).run(
            FocusInvitation.make({ id: closeFocusId }).pipe(Command.asNoop),
          )
        : $.model;
    },
    Changed: ($, message) => afterChange($.model, message),
  },
  view: (h, model) =>
    h.div.class("settings-invitation-sections").children(
      h.section
        .class("settings-section")
        .attr("aria-labelledby", "invite-user")
        .children(
          h.h2.id("invite-user").children("Invite a user"),
          h.form
            .class("settings-invitation-form")
            .on("submit", Message.Submitted(), { preventDefault: "always" })
            .children(
              field(
                h,
                "Email address",
                h.input
                  .class(inputClassName)
                  .attrs({
                    id: emailInputId,
                    name: "email",
                    type: "email",
                    autocomplete: "off",
                    maxlength: "320",
                    required: "",
                    readonly: model.busy ? "" : undefined,
                    "data-slot": "input",
                  })
                  .value(model.email)
                  .on("input", ({ value }) =>
                    Message.ChangedEmail({ email: value }),
                  ),
              ),
              button(h, {
                props: {
                  type: "submit",
                  disabled: model.busy,
                  focusableWhenDisabled: true,
                },
              })
                .id(sendButtonId)
                .children("Send invitation"),
            ),
          alert(
            {
              message:
                model.confirmation && !model.closeFocusId ? null : model.error,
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
        ),
      h.section
        .class("settings-section")
        .attr("aria-labelledby", pendingHeadingId)
        .children(
          h.h2
            .id(pendingHeadingId)
            .attr("tabindex", "-1")
            .children("Pending invitations"),
          model.loadError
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
                  button(h, {
                    variant: "outline",
                    onPress: Message.RequestedRetry(),
                  }).children("Retry loading invitations"),
                ),
              ]
            : model.invitations === null
              ? h.div
                  .class("settings-loading")
                  .children(spinner("Loading invitations…", h))
              : model.invitations.length === 0
                ? h.p("No pending invitations.")
                : itemGroup(
                    model.invitations.map((invitation) =>
                      invitationRow(h, invitation, model.busy),
                    ),
                    h,
                  ),
        ),
      model.confirmation && confirmationDialog(h, model.confirmation, model),
    ),
});

export const registerInvitationSettings = () => {
  if (customElements.get(element.tag)) return;
  BrowserHost.defineElement(element.tag, InvitationSettings, {
    props: {},
  }).pipe(Layer.launch, Effect.runFork);
};

export const invitationSettings = <Message>(h: HtmlBuilder<Message>) =>
  element.withMessage(h)([]);
