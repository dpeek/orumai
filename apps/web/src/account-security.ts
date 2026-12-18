import {
  button,
  dialogFooterClassName,
  field,
  inputClassName,
  ModalDialog,
  outlineIcon,
} from "@orumai/ui/effect";
import { Effect, Layer, Schema, Struct } from "effect";
import { Command, UiSchema } from "effect/ui";
import { BrowserHost, Html as EffectHtml, HtmlCommand } from "effect/ui/html";
import { CustomElement } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import { actionFields, type Message, Model } from "./account-settings.ts";
import { Account } from "./auth-contract.ts";
import { allMailPath } from "./inbox-contract.ts";
import { defaultMailboxId, mailboxUrl } from "./mail-settings-contract.ts";

const dialogId = "account-settings-dialog";

const Action = UiSchema.TaggedEnum(actionFields);
const Events = UiSchema.TaggedEnum({ Interacted: { action: Action } });
const SecurityMessage = UiSchema.TaggedEnum({
  Interacted: { action: Action },
  FocusField: {
    id: Schema.Literals(["email-code", "email-change-code", "new-email"]),
  },
});

const SecurityAccount = Account.mapFields(
  Struct.pick(["email", "emailVerified", "emailDeliveryEnabled"]),
);
const SecurityModel = Model.mapFields(Struct.omit(["request"]));
const Config = Schema.Struct({
  account: SecurityAccount,
  settings: SecurityModel,
  busy: Schema.Boolean,
});

const element = CustomElement.define({
  tag: "orumai-account-security",
  properties: { config: Schema.NullOr(Config) },
  events: { interacted: Events.cases.Interacted },
});

const emailTriggerId = "change-account-email-trigger";
const passwordTriggerId = "change-account-password-trigger";

const focusFields = {
  "email-code": EffectHtml.ref("email-code", "input"),
  "email-change-code": EffectHtml.ref("email-change-code", "input"),
  "new-email": EffectHtml.ref("new-email", "input"),
};

const Security = EffectHtml.component({
  name: "AccountSecurity",
  props: Schema.Struct(element.properties),
  model: Schema.Void,
  message: SecurityMessage,
  events: Events,
}).make({
  init: () => undefined,
  onPropsChange: ({ config }, previous) => {
    const settings = config?.settings;
    const before = previous.config?.settings;
    if (!settings || !before || settings.pending || settings.error) return;
    if (before.pending === "send" && settings.verification)
      return SecurityMessage.FocusField({ id: "email-code" });
    if (before.pending === "send-email-change" && settings.emailChange)
      return SecurityMessage.FocusField({ id: "email-change-code" });
    if (before.emailChange && !settings.emailChange && settings.dialog)
      return SecurityMessage.FocusField({ id: "new-email" });
  },
  update: {
    Interacted: ($, event) => $.emit(event),
    FocusField: ($, { id }) =>
      $.run(Command.asNoop(HtmlCommand.Focus.make({ ref: focusFields[id] }))),
  },
  view: (h) => {
    const config = h.props.config;
    if (!config) return h.div;
    const { account, settings, busy } = config;
    const { dialog, emailChange, verification, pending, error } = settings;
    const disabled = busy || pending !== null;
    const interact = (action: typeof Action.Type) =>
      Events.Interacted({ action });
    const action = (label: string, message: typeof Action.Type) =>
      button(h, {
        variant: "outline",
        size: "sm",
        props: { disabled },
        onPress: interact(message),
      }).children(label);
    const submit = (label: string) =>
      button(h, {
        size: "sm",
        props: { type: "submit", disabled, focusableWhenDisabled: true },
      }).children(label);
    const formField = (
      label: string,
      id: string,
      attributes: {
        type: "email" | "password" | "text";
        autocomplete: string;
        name?: string;
        inputmode?: "numeric";
        autofocus?: "";
      },
      ref?: (typeof focusFields)[keyof typeof focusFields],
    ) => {
      const input = h.input.class(inputClassName).attrs({
        id,
        "data-slot": "input",
        required: "",
        readonly: disabled ? "" : undefined,
        ...attributes,
        name: attributes.name ?? id,
      });
      return field(h, label, ref ? input.ref(ref) : input);
    };
    const passwordField = (
      name: string,
      label: string,
      autocomplete: "current-password" | "new-password",
      autofocus?: "",
    ) => formField(label, name, { type: "password", autocomplete, autofocus });
    const codeField = (id: "email-code" | "email-change-code") =>
      formField(
        "Verification code",
        id,
        {
          type: "text",
          autocomplete: "one-time-code",
          name: "code",
          inputmode: "numeric",
        },
        focusFields[id],
      );
    // Leave credential inputs uncontrolled for browser and password-manager autofill.
    const username = h.input.attrs({
      type: "hidden",
      name: "username",
      autocomplete: "username",
      value: account.email,
    });
    const form = (id: string, message: typeof Action.Type, key = id) =>
      h.form
        .key(key)
        .class("account-form")
        .attrs({ id, method: "post" })
        .on("submit", interact(message), { preventDefault: "always" });
    const cancel = action("Cancel", Action.CloseDialog());
    const footer = (label: string, startOver?: true) =>
      h.div
        .class(dialogFooterClassName)
        .attr("data-slot", "dialog-footer")
        .children(
          cancel,
          startOver
            ? action("Start over", Action.OpenDialog({ dialog: "email" }))
            : undefined,
          submit(label),
        );
    const alert = error ? h.p.attr("role", "alert").children(error) : undefined;

    const emailForm = () =>
      emailChange
        ? form(
            "confirm-account-email",
            Action.ConfirmEmailChange(),
            `${dialog?.key}-confirm`,
          ).children(
            h.p.attr("role", "status").children(
              emailChange.deliveredToPersonal
                ? [
                    "Enter the code delivered to your ",
                    h.a
                      .attrs({
                        href: mailboxUrl(allMailPath, defaultMailboxId),
                        target: "_blank",
                        rel: "noreferrer",
                      })
                      .children("Personal mailbox"),
                    ". It expires in 5 minutes.",
                  ]
                : `Enter the code sent to ${emailChange.email}. It expires in 5 minutes.`,
            ),
            codeField("email-change-code"),
            footer(
              pending === "confirm-email-change"
                ? "Confirming…"
                : "Confirm email change",
              true,
            ),
          )
        : form(
            "change-account-email",
            Action.SubmitEmailChange(),
            dialog?.key,
          ).children(
            h.p
              .class("account-hint")
              .children(
                "After you verify the new address, Orumai will sign out all browsers and notify your old address.",
              ),
            username,
            formField(
              "New email",
              "new-email",
              { type: "email", autocomplete: "email", autofocus: "" },
              focusFields["new-email"],
            ),
            passwordField(
              "email-current-password",
              "Current password",
              "current-password",
            ),
            footer(
              pending === "send-email-change"
                ? "Sending…"
                : "Send code to new email",
            ),
          );
    const passwordForm = () =>
      form(
        "change-account-password",
        Action.ChangePassword(),
        dialog?.key,
      ).children(
        h.p
          .class("account-hint")
          .children(
            "Use at least 15 characters. Changing your password signs out all browsers.",
          ),
        username,
        passwordField(
          "current-password",
          "Current password",
          "current-password",
          "",
        ),
        passwordField("new-password", "New password", "new-password"),
        passwordField(
          "confirm-password",
          "Confirm new password",
          "new-password",
        ),
        footer(pending === "password" ? "Changing…" : "Change password"),
      );

    const canVerify = !account.emailVerified && account.emailDeliveryEnabled;
    return h.div.children(
      h.div.class("account-row").children(
        h.div.class("account-label").children("Email"),
        h.div.class("account-editor").children(
          button(h, {
            variant: "outline",
            size: "sm",
            props: { disabled: disabled || !account.emailDeliveryEnabled },
            onPress: interact(Action.OpenDialog({ dialog: "email" })),
          })
            .attrs({
              id: emailTriggerId,
              "aria-haspopup": account.emailDeliveryEnabled
                ? "dialog"
                : undefined,
              "aria-controls": account.emailDeliveryEnabled
                ? dialogId
                : undefined,
              "aria-expanded": account.emailDeliveryEnabled
                ? dialog?.kind === "email"
                  ? "true"
                  : "false"
                : undefined,
              "aria-description": account.emailVerified
                ? "Email verified"
                : "Email unverified",
            })
            .children(
              h.span.class("account-email-address").children(account.email),
              account.emailVerified
                ? outlineIcon(h, ["M4 4h16v16H4z", "m8 12 3 3 5-6"])
                : undefined,
            ),
          account.emailDeliveryEnabled
            ? undefined
            : h.p
                .class("account-hint")
                .children("Email sending is unavailable on this deployment."),
          canVerify
            ? action(
                pending === "send"
                  ? "Sending…"
                  : verification
                    ? "Send a new code"
                    : "Send verification code",
                Action.SendCode(),
              )
            : undefined,
          canVerify && verification
            ? form("verify-account-email", Action.VerifyCode())
                .class("account-form account-verification")
                .children(
                  h.p
                    .class("account-hint")
                    .children(
                      "Check your inbox for a code that expires in 5 minutes.",
                    ),
                  codeField("email-code"),
                  submit(pending === "verify" ? "Verifying…" : "Verify email"),
                )
            : undefined,
          dialog ? undefined : alert,
        ),
      ),
      h.div.class("account-row").children(
        h.div.class("account-label").children("Password"),
        h.div.class("account-editor").children(
          button(h, {
            variant: "outline",
            size: "sm",
            props: { disabled },
            onPress: interact(Action.OpenDialog({ dialog: "password" })),
          })
            .attrs({
              id: passwordTriggerId,
              "aria-haspopup": "dialog",
              "aria-controls": dialogId,
              "aria-expanded": dialog?.kind === "password" ? "true" : "false",
            })
            .children("Change password"),
        ),
      ),
      ModalDialog(h, {
        key: dialogId,
        props: {
          config: {
            id: dialogId,
            open: dialog !== null,
            title:
              dialog?.kind === "email" ? "Change email" : "Change password",
            triggerId:
              dialog?.kind === "email" ? emailTriggerId : passwordTriggerId,
            pending: disabled,
            showCloseButton: false,
            contentInSlots: true,
          },
        },
        onEmit: (event) =>
          event._tag === "Dismissed"
            ? interact(Action.CloseDialog())
            : undefined,
        slots: {
          content: dialog
            ? h.div
                .class("account-dialog-content")
                .children(
                  dialog.kind === "email" ? emailForm() : passwordForm(),
                  alert,
                )
            : undefined,
        },
      }),
    );
  },
});

export const register = () => {
  if (customElements.get(element.tag)) return;
  BrowserHost.defineElement(element.tag, Security, {
    props: { config: null },
  }).pipe(Layer.launch, Effect.runFork);
};

export const view = <Parent>(
  account: typeof SecurityAccount.Type,
  settings: typeof Model.Type,
  busy: boolean,
  h: HtmlBuilder<Parent>,
  emit: (message: typeof Message.Type) => Parent,
) => {
  const host = element.withMessage(h);
  const { email, emailVerified, emailDeliveryEnabled } = account;
  const { pending, verification, dialog, emailChange, error } = settings;
  return host([
    h.Class("account-security"),
    host.Config({
      account: { email, emailVerified, emailDeliveryEnabled },
      settings: { pending, verification, dialog, emailChange, error },
      busy,
    }),
    host.OnInteracted(({ action }) => emit(action)),
  ]);
};
