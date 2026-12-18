import { alert, button, checkbox, nativeSelect } from "@orumai/ui";
import { Effect, Schema } from "effect";
import { Command } from "foldkit";
import type { Html, HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import {
  ChangedEmail,
  ChangeTaskField,
  emailChangePath,
  EmailVerification,
  emailVerificationPath,
  type HiddenTaskFields,
  passwordChangePath,
  PendingEmailChange,
  taskFieldPreferencePath,
  ThemePreference,
  themePreferencePath,
} from "./account-contract.ts";
import { Notification } from "./notifications.ts";

const DialogKind = Schema.Literals(["email", "password"]);

export const Model = Schema.Struct({
  request: Schema.NullOr(Schema.String),
  pending: Schema.NullOr(
    Schema.Literals([
      "send",
      "verify",
      "password",
      "send-email-change",
      "confirm-email-change",
    ]),
  ),
  verification: Schema.NullOr(EmailVerification),
  dialog: Schema.NullOr(
    Schema.Struct({ kind: DialogKind, key: Schema.String }),
  ),
  emailChange: Schema.NullOr(PendingEmailChange),
  error: Schema.String,
});
type Model = typeof Model.Type;
export const initial: Model = {
  request: null,
  pending: null,
  verification: null,
  dialog: null,
  emailChange: null,
  error: "",
};

export const actionFields = {
  SendCode: {},
  VerifyCode: {},
  ChangePassword: {},
  OpenDialog: { dialog: DialogKind },
  CloseDialog: {},
  SubmitEmailChange: {},
  ConfirmEmailChange: {},
};
export const Message = defineMessageUnion({
  ...actionFields,
  EmailChangeStarted: { change: PendingEmailChange },
  EmailChanged: ChangedEmail.fields,
  CodeSent: { verification: Schema.NullOr(EmailVerification) },
  EmailVerified: {},
  PasswordChanged: {},
  SignedOut: {},
  Failed: { error: Schema.String },
});
type Message = typeof Message.Type;

export const Appearance = Schema.Union([
  Schema.TaggedStruct("Idle", {}),
  Schema.TaggedStruct("Saving", {
    request: Schema.String,
    theme: ThemePreference,
  }),
  Schema.TaggedStruct("Failed", { theme: ThemePreference }),
]);
type Appearance = typeof Appearance.Type;

export const initialAppearance: Appearance = { _tag: "Idle" };

const SaveOutcome = Schema.Literals(["saved", "failed", "signed-out"]);

export const AppearanceMessage = defineMessageUnion({
  SelectedTheme: { value: Schema.String },
  RetriedTheme: {},
  FinishedSavingTheme: {
    request: Schema.String,
    outcome: SaveOutcome,
  },
});
type AppearanceMessage = typeof AppearanceMessage.Type;

export const TaskFieldSettings = Schema.Union([
  Schema.TaggedStruct("Idle", {}),
  Schema.TaggedStruct("Saving", {
    request: Schema.String,
    change: ChangeTaskField,
  }),
  Schema.TaggedStruct("Failed", {}),
]);
type TaskFieldSettings = typeof TaskFieldSettings.Type;
export const initialTaskFieldSettings: TaskFieldSettings = { _tag: "Idle" };

export const TaskFieldMessage = defineMessageUnion({
  Changed: ChangeTaskField.fields,
  FinishedSaving: { request: Schema.String, outcome: SaveOutcome },
});
type TaskFieldMessage = typeof TaskFieldMessage.Type;

export const displayedTheme = (
  saved: ThemePreference,
  appearance: Appearance,
) => (appearance._tag === "Saving" ? appearance.theme : saved);

export const applyDocumentTheme = (theme: ThemePreference) => {
  const root = document.documentElement;
  if (theme === "system") delete root.dataset.theme;
  else root.dataset.theme = theme;

  for (const meta of document.querySelectorAll<HTMLMetaElement>(
    'meta[name="theme-color"][data-color-scheme]',
  )) {
    const scheme = meta.dataset.colorScheme;
    meta.media =
      theme === "system"
        ? `(prefers-color-scheme: ${scheme})`
        : theme === scheme
          ? "all"
          : "not all";
  }
};

export const notificationKey = "account-settings";
export const OutMessage = defineMessageUnion({
  Notify: { notification: Notification },
  DismissNotification: { key: Schema.String },
});
export type OutMessage = typeof OutMessage.Type;

// Authentication details stay in their forms. Only a generic missed failure
// crosses into notification state; server messages may contain user input.
export const feedback = (
  model: Model,
  message: Message,
  visible: boolean,
): OutMessage | undefined => {
  if (!model.pending) return undefined;
  if (message._tag === "Failed")
    return visible
      ? OutMessage.DismissNotification({ key: notificationKey })
      : OutMessage.Notify({
          notification: {
            key: notificationKey,
            variant: "Error",
            title:
              "Could not complete the account change. Return to Settings to review and try again.",
          },
        });
  if (
    message._tag === "CodeSent" ||
    message._tag === "EmailVerified" ||
    message._tag === "EmailChangeStarted"
  )
    return OutMessage.DismissNotification({ key: notificationKey });
  return undefined;
};

const request = <Success>(
  path: string,
  body: object,
  onSuccess: (response: Response) => Promise<Success>,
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
    if (response.status === 401) return Message.SignedOut();
    if (response.ok) return onSuccess(response);
    const error = Schema.decodeUnknownSync(
      Schema.Struct({ error: Schema.String }),
    )(await response.json());
    return Message.Failed(error);
  }).pipe(
    Effect.catch(() =>
      Effect.succeed(
        Message.Failed({ error: "Could not complete the request. Try again." }),
      ),
    ),
  );

export const SaveTheme = Command.define("SaveAccountTheme", {
  args: { requestId: Schema.String, theme: ThemePreference },
  messages: [AppearanceMessage.FinishedSavingTheme],
  execute: ({ requestId, theme }) =>
    request(themePreferencePath, { theme }, async () => null).pipe(
      Effect.map((result) =>
        AppearanceMessage.FinishedSavingTheme({
          request: requestId,
          outcome: saveOutcome(result),
        }),
      ),
    ),
});

const saveOutcome = (
  result: ReturnType<typeof Message.SignedOut | typeof Message.Failed> | null,
): typeof SaveOutcome.Type =>
  result === null
    ? "saved"
    : result._tag === "SignedOut"
      ? "signed-out"
      : "failed";

export const SaveTaskField = Command.define("SaveAccountTaskField", {
  args: { requestId: Schema.String, change: ChangeTaskField },
  messages: [TaskFieldMessage.FinishedSaving],
  execute: ({ requestId, change }) =>
    request(taskFieldPreferencePath, change, async () => null).pipe(
      Effect.map((result) =>
        TaskFieldMessage.FinishedSaving({
          request: requestId,
          outcome: saveOutcome(result),
        }),
      ),
    ),
});

const form = (id: string) => {
  const element = document.getElementById(id);
  return element instanceof HTMLFormElement ? element : undefined;
};

const readCode = (id: string) => {
  const element = form(id);
  const value = element && new FormData(element).get("code");
  return typeof value === "string" && /^\d{6}$/.test(value.trim())
    ? value.trim()
    : null;
};

export const SendCode = Command.define("RequestEmailVerificationCode", {
  args: {},
  messages: [Message.CodeSent, Message.SignedOut, Message.Failed],
  execute: () =>
    request(emailVerificationPath, {}, async (response) =>
      Message.CodeSent({
        verification:
          response.status === 204
            ? null
            : Schema.decodeUnknownSync(EmailVerification)(
                await response.json(),
              ),
      }),
    ),
});

export const VerifyCode = Command.define("VerifyAccountEmail", {
  args: { verification: EmailVerification },
  messages: [Message.EmailVerified, Message.SignedOut, Message.Failed],
  execute: ({ verification }) =>
    Effect.suspend(() => {
      const code = readCode("verify-account-email");
      if (!code) {
        return Effect.succeed(
          Message.Failed({ error: "Enter the six-digit code." }),
        );
      }
      return request(
        `${emailVerificationPath}/confirm`,
        { ...verification, code },
        async () => Message.EmailVerified(),
      );
    }),
});

export const SubmitEmailChange = Command.define("SubmitEmailChange", {
  args: {},
  messages: [Message.EmailChangeStarted, Message.SignedOut, Message.Failed],
  execute: () =>
    Effect.suspend(() => {
      const element = form("change-account-email");
      if (!element)
        return Effect.succeed(
          Message.Failed({ error: "Could not read the email form." }),
        );
      const fields = new FormData(element);
      const email = fields.get("new-email");
      const currentPassword = fields.get("email-current-password");
      const passwordInput = element.querySelector<HTMLInputElement>(
        "#email-current-password",
      );
      if (passwordInput) passwordInput.value = "";
      return request(
        emailChangePath,
        { email, currentPassword },
        async (response) =>
          Message.EmailChangeStarted({
            change: Schema.decodeUnknownSync(PendingEmailChange)(
              await response.json(),
            ),
          }),
      );
    }),
});

export const ConfirmEmailChange = Command.define("ConfirmEmailChange", {
  args: { id: PendingEmailChange.fields.id },
  messages: [Message.EmailChanged, Message.SignedOut, Message.Failed],
  execute: ({ id }) =>
    Effect.suspend(() => {
      const code = readCode("confirm-account-email");
      if (!code)
        return Effect.succeed(
          Message.Failed({ error: "Enter the six-digit code." }),
        );
      return request(
        `${emailChangePath}/confirm`,
        { id, code },
        async (response) =>
          Message.EmailChanged(
            Schema.decodeUnknownSync(ChangedEmail)(await response.json()),
          ),
      );
    }),
});

export const ChangePassword = Command.define("ChangeAccountPassword", {
  args: {},
  messages: [Message.PasswordChanged, Message.SignedOut, Message.Failed],
  execute: () =>
    Effect.suspend(() => {
      const element = form("change-account-password");
      if (!element)
        return Effect.succeed(
          Message.Failed({ error: "Could not read the password form." }),
        );
      const fields = new FormData(element);
      const currentPassword = fields.get("current-password");
      const newPassword = fields.get("new-password");
      if (newPassword !== fields.get("confirm-password"))
        return Effect.succeed(
          Message.Failed({ error: "The new passwords do not match." }),
        );

      return request(
        passwordChangePath,
        { currentPassword, newPassword },
        async () => {
          element.reset();
          return Message.PasswordChanged();
        },
      );
    }),
});

const themeLabels = {
  system: "System",
  light: "Light",
  dark: "Dark",
} satisfies Record<ThemePreference, string>;

export const row = <Parent>(
  label: Html,
  editor: Html[],
  h: HtmlBuilder<Parent>,
) =>
  h.div(
    [h.Class("account-row")],
    [
      h.div([h.Class("account-label")], [label]),
      h.div([h.Class("account-editor")], editor),
    ],
  );

export const appearanceView = <Parent>(
  saved: ThemePreference,
  appearance: Appearance,
  busy: boolean,
  h: HtmlBuilder<Parent>,
  emit: (message: AppearanceMessage) => Parent,
) => {
  const saving = appearance._tag === "Saving";
  return row(
    h.label([h.For("account-theme")], ["Theme"]),
    [
      nativeSelect(
        {
          label: "Theme",
          showLabel: false,
          attributes: [h.Id("account-theme")],
          value: displayedTheme(saved, appearance),
          options: ThemePreference.literals.map((value) => ({
            value,
            label: themeLabels[value],
          })),
          disabled: busy || saving,
          onChange: (value) => emit(AppearanceMessage.SelectedTheme({ value })),
        },
        h,
      ),
      ...(saving ? [h.p([h.Role("status")], ["Saving theme…"])] : []),
      alert(
        {
          message:
            appearance._tag === "Failed"
              ? "Could not save your theme. Your previous theme has been restored."
              : null,
          severity: "error",
          announcement: "alert",
          action:
            appearance._tag === "Failed"
              ? button(
                  {
                    variant: "outline",
                    size: "sm",
                    disabled: busy,
                    onClick: emit(AppearanceMessage.RetriedTheme()),
                    children: ["Retry"],
                  },
                  h,
                )
              : undefined,
        },
        h,
      ),
    ],
    h,
  );
};

const taskFieldLabels = {
  priority: "Hide priority",
  dueOn: "Hide due date",
} satisfies Record<keyof HiddenTaskFields, string>;

export const taskFieldsView = <Parent>(
  saved: HiddenTaskFields,
  settings: TaskFieldSettings,
  busy: boolean,
  h: HtmlBuilder<Parent>,
  emit: (message: TaskFieldMessage) => Parent,
) => {
  const saving = settings._tag === "Saving";
  return row(
    h.span([h.Id("account-task-fields")], ["Task fields"]),
    [
      h.div(
        [
          h.Class("account-editor"),
          h.Role("group"),
          h.AriaLabelledBy("account-task-fields"),
          h.AriaDescribedBy("account-task-fields-description"),
        ],
        [
          h.p(
            [h.Id("account-task-fields-description")],
            ["Applies to task details and creation."],
          ),
          ...ChangeTaskField.fields.field.literals.map((field) =>
            checkbox(
              {
                id: `account-task-field-${field}`,
                label: taskFieldLabels[field],
                checked:
                  saving && settings.change.field === field
                    ? settings.change.hidden
                    : saved[field],
                disabled: busy || saving,
                onToggle: (hidden) =>
                  emit(TaskFieldMessage.Changed({ field, hidden })),
              },
              h,
            ),
          ),
        ],
      ),
      ...(saving ? [h.p([h.Role("status")], ["Saving task settings…"])] : []),
      alert(
        {
          message:
            settings._tag === "Failed"
              ? "Could not save task field settings. Try again."
              : null,
          severity: "error",
          announcement: "alert",
        },
        h,
      ),
    ],
    h,
  );
};
