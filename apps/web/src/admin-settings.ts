import { alert, button, field, input } from "@orumai/ui";
import { Effect, Schema } from "effect";
import { Command, Submodel, Update } from "foldkit";
import { defineMessageUnion } from "foldkit/message";
import { invitationsPath } from "./account-invitation-contract.ts";

export const Model = Schema.Struct({
  request: Schema.NullOr(Schema.String),
  sent: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});
type Model = typeof Model.Type;

export const initial: Model = { request: null, sent: false, error: null };

export const Message = defineMessageUnion({
  Submitted: {},
  Finished: { request: Schema.String, error: Schema.NullOr(Schema.String) },
});
type Message = typeof Message.Type;

const formId = "send-invitation";
const InvitationError = Schema.Struct({ error: Schema.NonEmptyString });
const sendFailed = "Could not send the invitation. Try again.";

const SendInvitation = Command.define("SendAccountInvitation", {
  args: { request: Schema.String, email: Schema.String },
  messages: [Message.Finished],
  execute: ({ request, email }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(invitationsPath, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-effect-auth-csrf": "1",
        },
        body: JSON.stringify({ email }),
        signal,
      });
      if (response.status === 201) return null;
      const { error } = Schema.decodeUnknownSync(InvitationError)(
        await response.json(),
      );
      return error;
    }).pipe(
      Effect.catch(() => Effect.succeed(sendFailed)),
      Effect.map((error) => Message.Finished({ request, error })),
    ),
});

export const update = (model: Model, message: Message) =>
  Message.match<Update.Return<Model, Message>>(message, {
    Submitted: () => {
      if (model.request) return { model };
      const form = document.getElementById(formId);
      const email =
        form instanceof HTMLFormElement
          ? new FormData(form).get("email")
          : null;
      if (typeof email !== "string" || !email.trim())
        return { model: { ...initial, error: "Enter a valid email address." } };
      const request = crypto.randomUUID();
      return {
        model: { ...initial, request },
        commands: [SendInvitation({ request, email })],
      };
    },
    Finished: ({ request, error }) =>
      model.request === request
        ? { model: { request: null, sent: error === null, error } }
        : { model },
  });

export const view = Submodel.defineView<Model, Message>((model, h) =>
  h.section(
    [h.Class("settings-section"), h.AriaLabelledBy("settings-invitations")],
    [
      h.h2([h.Id("settings-invitations")], ["Invite a user"]),
      h.p(
        [],
        [
          "The recipient has 24 hours to use the link to verify their email and set a password. Sending another invitation replaces their previous unused link.",
        ],
      ),
      h.form(
        [h.Id(formId), h.Method("post"), h.OnSubmit(Message.Submitted())],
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
              ],
              h,
            ),
            h,
          ),
          alert(
            { message: model.error, severity: "error", announcement: "alert" },
            h,
          ),
          button(
            {
              type: "submit",
              disabled: model.request !== null,
              focusableWhenDisabled: true,
              children: [model.request ? "Sending…" : "Send invitation"],
            },
            h,
          ),
          alert(
            {
              message: model.sent ? "Invitation sent." : null,
              severity: "success",
              announcement: "status",
            },
            h,
          ),
        ],
      ),
    ],
  ),
);
