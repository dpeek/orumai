import { appName, workspacePath } from "@orumai/core";
import { buttonClassName, fieldClassNames, inputClassName } from "@orumai/ui";
import { alert } from "@orumai/ui/effect";
import { EmailDelivery } from "@yielded/auth";
import { Effect, Layer, Option, Redacted, Schema } from "effect";
import { Command, Head, UiSchema } from "effect/ui";
import { BrowserHost, Html } from "effect/ui/html";
import { Button } from "effect/ui/kit";
import {
  acceptInvitationPage,
  InvitationSecret,
  redeemInvitationPath,
} from "./account-invitation-contract.ts";
import {
  forgotPasswordPage,
  passwordResetPath,
  resetPasswordPage,
} from "./password-recovery-contract.ts";

const Model = Schema.Struct({
  phase: Schema.Literals([
    "request",
    "requested",
    "reset",
    "reset-complete",
    "invalid",
  ]),
  pending: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});
type Model = typeof Model.Type;

const Message = UiSchema.TaggedEnum({
  Submitted: {},
  Requested: {},
  ResetComplete: {},
  Failed: { error: Schema.String },
});
type Message = typeof Message.Type;

const submit = <Success extends Message>(
  path: string,
  body: object,
  success: Success,
) =>
  Effect.tryPromise(async (signal) => {
    const response = await fetch(path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
      },
      body: JSON.stringify(body),
      signal,
    });
    if (response.ok) return success;
    const { error } = Schema.decodeUnknownSync(
      Schema.Struct({ error: Schema.String }),
    )(await response.json());
    return Message.Failed({ error });
  }).pipe(
    Effect.catch(() =>
      Effect.succeed(
        Message.Failed({ error: "Could not complete the request. Try again." }),
      ),
    ),
  );

const readInvitation = () => {
  if (!location.hash) return undefined;
  const secret = location.hash.slice(1);
  history.replaceState(history.state, "", acceptInvitationPage);
  return Schema.is(InvitationSecret)(secret)
    ? Redacted.make(secret)
    : undefined;
};

const readResetLink = () => {
  if (!location.hash) return undefined;
  const fragment = Redacted.make(location.hash);
  history.replaceState(history.state, "", resetPasswordPage);
  return Option.getOrUndefined(
    Effect.runSync(
      EmailDelivery.parseLinkFragment(fragment).pipe(Effect.option),
    ),
  );
};

const formId = "password-recovery";

const inputField = (
  h: Html.H<Message>,
  label: string,
  id: string,
  name: string,
  type: "email" | "password",
) =>
  h.label
    .class(fieldClassNames.root)
    .attr("data-slot", "field")
    .children(
      h.span
        .class(fieldClassNames.label)
        .attr("data-slot", "field-label")
        .children(label),
      h.input.class(inputClassName).attrs({
        id,
        name,
        type,
        autocomplete: type === "password" ? "new-password" : "username",
        required: "",
        "data-slot": "input",
      }),
    );

const formView = (h: Html.H<Message>, model: Model, inviting: boolean) => {
  const requesting = model.phase === "request";
  const label = requesting
    ? "Send reset link"
    : inviting
      ? "Create account"
      : "Reset password";
  const pendingLabel = requesting
    ? "Requesting…"
    : inviting
      ? "Creating account…"
      : "Resetting…";

  return h.form
    .attrs({ id: formId, method: "post" })
    .on("submit", Message.Submitted(), { preventDefault: "always" })
    .children(
      requesting
        ? inputField(h, "Email", "recovery-email", "email", "email")
        : [
            h.p(
              inviting
                ? "Set a password of at least 15 characters for your Orumai account."
                : "Use at least 15 characters. Resetting your password signs out all browsers.",
            ),
            inputField(
              h,
              "New password",
              "new-password",
              "new-password",
              "password",
            ),
            inputField(
              h,
              "Confirm new password",
              "confirm-password",
              "confirm-password",
              "password",
            ),
          ],
      alert(
        { message: model.error, severity: "error", announcement: "alert" },
        h,
      ),
      Button(h, {
        props: {
          type: model.pending ? "button" : "submit",
          disabled: model.pending,
          focusableWhenDisabled: true,
        },
      })
        .class(buttonClassName({}))
        .attr("data-slot", "button")
        .children(model.pending ? pendingLabel : label),
    );
};

const pageBody = (h: Html.H<Message>, model: Model, inviting: boolean) => {
  switch (model.phase) {
    case "request":
    case "reset":
      return formView(h, model, inviting);
    case "requested":
      return h.p
        .attr("role", "status")
        .children(
          "If that address is verified on Orumai, check your inbox for a reset link. The link expires in five minutes.",
        );
    case "reset-complete":
      return h.p
        .attr("role", "status")
        .children(
          inviting
            ? "Your email is verified. Sign in with the invited address and your new password."
            : "Password reset. Sign in with your new password.",
        );
    case "invalid":
      return alert(
        {
          message: inviting
            ? "Reopen the invitation link from your email or ask the Orumai administrator for a new one."
            : "This reset link is invalid or missing. Reopen it from your email or request a new link.",
          severity: "error",
          announcement: "alert",
        },
        h,
      );
  }
};

export const isRecoveryPage = (pathname: string) =>
  pathname === forgotPasswordPage ||
  pathname === resetPasswordPage ||
  pathname === acceptInvitationPage;

export const run = (pathname: string) => {
  const inviting = pathname === acceptInvitationPage;
  const resetting = pathname === resetPasswordPage;
  const settingPassword = resetting || inviting;
  let invitation = inviting ? readInvitation() : undefined;
  let link = resetting ? readResetLink() : undefined;
  const title = inviting
    ? "Accept your invitation"
    : resetting
      ? "Reset password"
      : "Forgot password";
  const container = document.getElementById("root");
  if (!container) return;

  const Submit = Command.make("SubmitPasswordRecovery", {}, () =>
    Effect.gen(function* () {
      // Read passwords from the form so they stay out of UI state and messages.
      const form = document.getElementById(formId);
      if (!(form instanceof HTMLFormElement))
        return Message.Failed({ error: "Could not read the form." });

      const values = new FormData(form);
      if (!settingPassword) {
        return yield* submit(
          passwordResetPath,
          { email: values.get("email") },
          Message.Requested(),
        );
      }
      const newPassword = values.get("new-password");
      const confirmPassword = values.get("confirm-password");
      form.reset();
      if (newPassword !== confirmPassword)
        return Message.Failed({ error: "The new passwords do not match." });

      if (invitation) {
        const result = yield* submit(
          redeemInvitationPath,
          { secret: Redacted.value(invitation), newPassword },
          Message.ResetComplete(),
        );
        if (result._tag === "ResetComplete") invitation = undefined;
        return result;
      }
      if (!link)
        return Message.Failed({ error: "Reopen the link from your email." });

      const result = yield* submit(
        `${passwordResetPath}/complete`,
        {
          reference: link.reference,
          secret: Redacted.value(link.secret),
          newPassword,
        },
        Message.ResetComplete(),
      );
      if (result._tag === "ResetComplete") link = undefined;
      return result;
    }),
  );

  const RecoveryPage = Html.component({
    name: "PasswordRecovery",
    model: Model,
    message: Message,
  }).make({
    init: (): Model => ({
      phase: settingPassword
        ? invitation || link
          ? "reset"
          : "invalid"
        : "request",
      pending: false,
      error: null,
    }),
    update: {
      Submitted: ($) =>
        $.model.pending
          ? $.model
          : $.evolve({ pending: true, error: null }).run(Submit.make()),
      Requested: ($) =>
        $.evolve({ phase: "requested", pending: false, error: null }),
      ResetComplete: ($) =>
        $.evolve({ phase: "reset-complete", pending: false, error: null }),
      Failed: ($, { error }) => $.evolve({ pending: false, error }),
    },
    head: () => [Head.title(`${title} · ${appName}`)],
    view: (h, model) =>
      h.main
        .class("standalone")
        .children(
          h.h1(title),
          pageBody(h, model, inviting),
          h.div
            .class("password-recovery-links")
            .children(
              resetting &&
                (model.phase === "invalid" || model.phase === "reset") &&
                h.a
                  .attr("href", forgotPasswordPage)
                  .children("Request a new link"),
              h.a.attr("href", workspacePath).children("Back to sign in"),
            ),
        ),
  });

  BrowserHost.mount(RecoveryPage, {}, container).pipe(
    Layer.launch,
    Effect.runFork,
  );
};
