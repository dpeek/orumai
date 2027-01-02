import { Html as BrowserHtml } from "effect/ui/html";
import { attribute, applyAttributes } from "@orumai/ui/view-attributes";
import {
  alert,
  buttonClassName,
  buttonElement as button,
  Checkbox,
  nativeSelect,
} from "@orumai/ui";
import { Schema } from "effect";
import { UiSchema, type View } from "effect/ui";
import { Html as EffectHtml } from "effect/ui/html";
import {
  ChangeTaskField,
  HiddenTaskFields,
  ThemePreference,
} from "./account-contract.ts";
import {
  type Appearance,
  displayedTheme,
  type TaskFieldSettings,
} from "./account-settings.ts";
import { VaultAutoLock } from "./vault-session.ts";

type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const Action = UiSchema.TaggedEnum({
  SelectedTheme: { value: Schema.String },
  RetriedTheme: {},
  ChangedTaskField: ChangeTaskField.fields,
  SelectedVaultAutoLock: { value: Schema.String },
});
const Events = UiSchema.TaggedEnum({ Interacted: { action: Action } });

const SaveStatus = Schema.Literals(["Idle", "Saving", "Failed"]);
const Config = Schema.Struct({
  theme: ThemePreference,
  themeStatus: SaveStatus,
  hiddenTaskFields: HiddenTaskFields,
  taskFieldStatus: SaveStatus,
  vaultAutoLock: Schema.NullOr(VaultAutoLock),
  busy: Schema.Boolean,
});

const themeLabels = {
  system: "System",
  light: "Light",
  dark: "Dark",
} satisfies Record<ThemePreference, string>;

const taskFieldLabels = {
  priority: "Hide priority",
  dueOn: "Hide due date",
} satisfies Record<keyof HiddenTaskFields, string>;

const autoFillSettings = (userAgent = "") => {
  const clients = userAgent
    .split(" ")
    .filter(
      (token) =>
        token.startsWith("OrumaiMac/") || token.startsWith("OrumaiMobile/"),
    );
  if (clients.length !== 1) return;
  switch (clients[0]) {
    case "OrumaiMac/1":
      return { label: "This Mac", href: "/app/settings/mac-autofill" };
    case "OrumaiMobile/1":
      return { label: "This iPhone", href: "/app/settings/ios-autofill" };
  }
};

export const Preferences = EffectHtml.component({
  name: "AccountPreferences",
  props: Schema.Struct({ config: Schema.NullOr(Config) }),
  model: Schema.Void,
  message: Events,
  events: Events,
}).make({
  init: () => undefined,
  update: { Interacted: ($, event) => $.emit(event) },
  view: (h) => {
    const config = h.props.config;
    if (!config) return h.div;
    const {
      theme,
      themeStatus,
      hiddenTaskFields,
      taskFieldStatus,
      vaultAutoLock,
      busy,
    } = config;
    const interact = (action: typeof Action.Type) =>
      Events.Interacted({ action });
    const row = (
      label: View.Input<typeof Events.Type>,
      ...editor: View.Input<typeof Events.Type>[]
    ) =>
      h.div
        .class("account-row")
        .children(
          h.div.class("account-label").children(label),
          h.div.class("account-editor").children(...editor),
        );
    const themeId = "account-theme";
    const taskFieldsId = "account-task-fields";
    const taskFieldsDescriptionId = "account-task-fields-description";
    const autoLockId = "account-vault-auto-lock";
    const autoFill = autoFillSettings(globalThis.navigator?.userAgent);

    return h.div.children(
      row(
        h.label.attr("for", themeId).children("Theme"),
        nativeSelect(
          {
            id: themeId,
            label: "Theme",
            showLabel: false,
            value: theme,
            options: ThemePreference.literals.map((value) => ({
              value,
              label: themeLabels[value],
            })),
            disabled: busy || themeStatus === "Saving",
            onChange: (value) => interact(Action.SelectedTheme({ value })),
          },
          h,
        ),
        themeStatus === "Saving" &&
          h.p.attr("role", "status").children("Saving theme…"),
        alert(
          {
            message:
              themeStatus === "Failed"
                ? "Could not save your theme. Your previous theme has been restored."
                : null,
            severity: "error",
            announcement: "alert",
            action: button(h, {
              variant: "outline",
              size: "sm",
              props: { disabled: busy },
              onPress: interact(Action.RetriedTheme()),
            }).children("Retry"),
          },
          h,
        ),
      ),
      row(
        h.span.id(taskFieldsId).children("Task fields"),
        h.div
          .class("account-editor")
          .attrs({
            role: "group",
            "aria-labelledby": taskFieldsId,
            "aria-describedby": taskFieldsDescriptionId,
          })
          .children(
            h.p
              .id(taskFieldsDescriptionId)
              .children("Applies to task details and creation."),
            ChangeTaskField.fields.field.literals.map((field) =>
              Checkbox(h, {
                key: field,
                props: {
                  controlId: `account-task-field-${field}`,
                  label: taskFieldLabels[field],
                  checked: hiddenTaskFields[field],
                  disabled: busy || taskFieldStatus === "Saving",
                  accent: null,
                },
                onEmit: {
                  Toggled: ({ checked }) =>
                    interact(
                      Action.ChangedTaskField({ field, hidden: checked }),
                    ),
                },
              }),
            ),
          ),
        taskFieldStatus === "Saving" &&
          h.p.attr("role", "status").children("Saving task settings…"),
        alert(
          {
            message:
              taskFieldStatus === "Failed"
                ? "Could not save task field settings. Try again."
                : null,
            severity: "error",
            announcement: "alert",
          },
          h,
        ),
      ),
      vaultAutoLock !== null &&
        row(
          h.label.attr("for", autoLockId).children("Vault auto-lock"),
          nativeSelect(
            {
              id: autoLockId,
              label: "Vault auto-lock",
              showLabel: false,
              value: vaultAutoLock,
              options: [
                { value: "navigation", label: "Lock on navigation" },
                { value: "sign-out", label: "Lock on sign out" },
              ],
              onChange: (value) =>
                interact(Action.SelectedVaultAutoLock({ value })),
            },
            h,
          ),
        ),
      vaultAutoLock !== null &&
        autoFill &&
        row(
          autoFill.label,
          h.a
            .attrs({
              href: autoFill.href,
              // Let WebKit handle this link instead of the workspace router.
              target: "_top",
              "data-slot": "button",
            })
            .class(buttonClassName({ variant: "outline", size: "sm" }))
            .children("AutoFill settings…"),
        ),
    );
  },
});

export const view = <Parent>(
  {
    theme,
    appearance,
    hiddenTaskFields,
    taskFieldSettings,
    vaultAutoLock,
    busy,
  }: {
    theme: ThemePreference;
    appearance: typeof Appearance.Type;
    hiddenTaskFields: HiddenTaskFields;
    taskFieldSettings: typeof TaskFieldSettings.Type;
    vaultAutoLock: VaultAutoLock | null;
    busy: boolean;
  },
  h: HtmlBuilder<Parent>,
  emit: (action: typeof Action.Type) => Parent,
) => {
  return applyAttributes(h.div, [
    attribute("class", "account-preferences"),
  ]).children(
    Preferences(h, {
      props: {
        config: {
          theme: displayedTheme(theme, appearance),
          themeStatus: appearance._tag,
          hiddenTaskFields:
            taskFieldSettings._tag === "Saving"
              ? {
                  ...hiddenTaskFields,
                  [taskFieldSettings.change.field]:
                    taskFieldSettings.change.hidden,
                }
              : hiddenTaskFields,
          taskFieldStatus: taskFieldSettings._tag,
          vaultAutoLock,
          busy,
        },
      },
      onEmit: { Interacted: ({ action }) => emit(action) },
    }),
  );
};
