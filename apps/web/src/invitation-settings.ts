import {
  alert,
  button,
  field,
  input,
  item,
  itemGroup,
  spinner,
} from "@orumai/ui";
import { Effect, Schema } from "effect";
import { Command, Submodel, Update } from "foldkit";
import { focus } from "foldkit/dom";
import { defineMessageUnion } from "foldkit/message";
import {
  InvitationId,
  invitationsPath,
  PendingInvitations,
  resendInvitationPath,
  withdrawInvitationPath,
} from "./account-invitation-contract.ts";
import { adminRequest } from "./admin-settings-client.ts";

export const Model = Schema.Struct({
  invitations: Schema.NullOr(PendingInvitations),
  request: Schema.NullOr(Schema.String),
  email: Schema.String,
  error: Schema.NullOr(Schema.String),
  loadError: Schema.NullOr(Schema.String),
  status: Schema.NullOr(Schema.String),
});
type Model = typeof Model.Type;

export const initial: Model = {
  invitations: null,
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
  Invoked: { action: Action },
  Loaded: {
    request: Schema.String,
    invitations: Schema.NullOr(PendingInvitations),
    error: Schema.NullOr(Schema.String),
    withdrawnId: Schema.NullOr(InvitationId),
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
  args: { request: Schema.String, withdrawnId: Schema.NullOr(InvitationId) },
  messages: [Message.Loaded],
  execute: ({ request, withdrawnId }) =>
    adminRequest(
      invitationsPath,
      "Could not load invitations. Try again.",
      async (response) =>
        Schema.decodeUnknownSync(PendingInvitations)(await response.json()),
    ).pipe(
      Effect.match({
        onSuccess: (invitations) =>
          Message.Loaded({ request, invitations, error: null, withdrawnId }),
        onFailure: (error) =>
          Message.Loaded({ request, invitations: null, error, withdrawnId }),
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

const focusList = Command.define("FocusPendingInvitations", {
  messages: [Message.Focused],
  execute: focus("#pending-invitations", { preventScroll: true }).pipe(
    Effect.ignore,
    Effect.as(Message.Focused()),
  ),
});

const reload = (
  model: Model,
  withdrawnId: typeof InvitationId.Type | null = null,
) => {
  const request = crypto.randomUUID();
  return {
    model: { ...model, request, loadError: null },
    commands: [load({ request, withdrawnId })],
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
    Submitted: () =>
      update(
        model,
        Message.Invoked({ action: Action.Send({ email: model.email }) }),
      ),
    Invoked: ({ action }) => {
      if (model.request) return { model };
      if (action._tag === "Send" && !action.email.trim())
        return {
          model: {
            ...model,
            error: "Enter a valid email address.",
            status: null,
          },
        };
      const request = crypto.randomUUID();
      return {
        model: { ...model, request, error: null, status: null },
        commands: [save({ request, action })],
      };
    },
    Loaded: ({ invitations, error, withdrawnId }) => ({
      model: { ...model, invitations, request: null, loadError: error },
      ...(withdrawnId && !invitations?.some(({ id }) => id === withdrawnId)
        ? { commands: [focusList()] }
        : {}),
    }),
    Finished: ({ action, error }) =>
      reload(
        {
          ...model,
          email: !error && action._tag === "Send" ? "" : model.email,
          error,
          status: error ? null : statusFor[action._tag],
        },
        action._tag === "Withdraw" ? action.id : null,
      ),
    Focused: () => ({ model }),
  });
};

const expiryFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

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
            { message: model.error, severity: "error", announcement: "alert" },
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
        [h.Class("settings-section"), h.AriaLabelledBy("pending-invitations")],
        [
          h.h2(
            [h.Id("pending-invitations"), h.Tabindex(-1)],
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
                      model.invitations.map(({ id, email, expiresAt }) =>
                        item(
                          {
                            key: email,
                            title: email,
                            description: h.span(
                              [],
                              [
                                "Expires ",
                                h.time(
                                  [
                                    h.Datetime(
                                      new Date(expiresAt).toISOString(),
                                    ),
                                  ],
                                  [expiryFormat.format(expiresAt)],
                                ),
                              ],
                            ),
                            action: h.div(
                              [h.Class("settings-invitation-actions")],
                              [
                                button(
                                  {
                                    size: "sm",
                                    variant: "outline",
                                    disabled: model.request !== null,
                                    focusableWhenDisabled: true,
                                    ariaLabel: `Resend invitation to ${email}`,
                                    onClick: Message.Invoked({
                                      action: Action.Resend({ id }),
                                    }),
                                    children: ["Resend"],
                                  },
                                  h,
                                ),
                                button(
                                  {
                                    size: "sm",
                                    variant: "ghost",
                                    disabled: model.request !== null,
                                    focusableWhenDisabled: true,
                                    ariaLabel: `Withdraw invitation to ${email}`,
                                    onClick: Message.Invoked({
                                      action: Action.Withdraw({ id }),
                                    }),
                                    children: ["Withdraw"],
                                  },
                                  h,
                                ),
                              ],
                            ),
                          },
                          h,
                        ),
                      ),
                      h,
                    ),
                  ]),
        ],
      ),
    ],
  ),
);
