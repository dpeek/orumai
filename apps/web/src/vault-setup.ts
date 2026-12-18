import { alert, button, field, inputClassName } from "@orumai/ui/effect";
import { Effect, Layer, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { BrowserHost, Html, HtmlSubscription } from "effect/ui/html";
import { CustomElement } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import { createVaultSetup } from "./vault-crypto.ts";
import { vaultReader } from "./vault-reader.ts";
import { VaultAutoLock } from "./vault-session.ts";
import {
  vaultPasswordMaximum,
  vaultPasswordMinimum,
  vaultSetupPath,
  VaultSetupStatus,
} from "./vault-setup-contract.ts";
import {
  initialVaultHeader,
  VaultWorkspaceHeader,
} from "./vault-workspace-header.ts";
import { workspaceDrawerMedia } from "./workspace.ts";

const formId = "vault-setup";
const passwordId = "vault-master-password";
const confirmationId = "vault-confirm-master-password";
const helpId = "vault-password-help";
const PasswordField = Schema.Literals(["password", "confirmation"]);

const Model = Schema.Struct({
  status: Schema.NullOr(VaultSetupStatus),
  pending: Schema.Boolean,
  error: Schema.NullOr(
    Schema.Struct({
      message: Schema.String,
      field: Schema.optionalKey(PasswordField),
    }),
  ),
  drawer: Schema.Boolean,
});
type Model = typeof Model.Type;

const Message = UiSchema.TaggedEnum({
  Requested: {},
  Submitted: {},
  Loaded: { status: VaultSetupStatus },
  AlreadyInitialized: {},
  Failed: {
    error: Schema.String,
    reload: Schema.Boolean,
    field: Schema.optionalKey(PasswordField),
  },
  ChangedViewport: { drawer: Schema.Boolean },
});
type Message = typeof Message.Type;

const Load = Command.make("LoadVaultSetup", {}, () =>
  Effect.tryPromise(async (signal) => {
    const response = await fetch(vaultSetupPath, { cache: "no-store", signal });
    if (!response.ok) throw new Error("Vault status unavailable");
    return Message.Loaded({
      status: Schema.decodeUnknownSync(VaultSetupStatus)(await response.json()),
    });
  }).pipe(
    Effect.catch(() =>
      Effect.succeed(
        Message.Failed({
          error: "Could not load your vault status.",
          reload: true,
        }),
      ),
    ),
  ),
);

const Create = Command.make(
  "CreateVault",
  { args: { kdfSalt: Schema.String } },
  ({ kdfSalt }) =>
    Effect.tryPromise(async (signal) => {
      const form = document.getElementById(formId);
      const passwordInput = form?.querySelector(`#${passwordId}`);
      const confirmationInput = form?.querySelector(`#${confirmationId}`);
      if (
        !(form instanceof HTMLFormElement) ||
        !(passwordInput instanceof HTMLInputElement) ||
        !(confirmationInput instanceof HTMLInputElement)
      )
        return Message.Failed({
          error: "Could not read the vault setup form.",
          reload: false,
        });

      // Keep passwords out of UI state, messages, and native form submissions.
      const password = passwordInput.value;
      const confirmation = confirmationInput.value;
      if (
        password.length < vaultPasswordMinimum ||
        password.length > vaultPasswordMaximum ||
        !password.trim()
      )
        return Message.Failed({
          error: `Use a master password between ${vaultPasswordMinimum} and ${vaultPasswordMaximum} characters.`,
          reload: false,
          field: "password",
        });
      if (password !== confirmation)
        return Message.Failed({
          error: "The master passwords must match.",
          reload: false,
          field: "confirmation",
        });
      form.reset();

      const keys = await createVaultSetup(password, kdfSalt);
      const response = await fetch(vaultSetupPath, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-effect-auth-csrf": "1",
        },
        body: JSON.stringify(keys),
        signal,
      });
      if (response.status === 409) return Message.AlreadyInitialized();
      if (!response.ok) throw new Error("Vault setup failed");
      return Message.Loaded({ status: { initialized: true } });
    }).pipe(
      Effect.catch(() =>
        Effect.succeed(
          Message.Failed({
            error:
              "Could not confirm vault setup. Check the vault status before trying again.",
            reload: true,
          }),
        ),
      ),
    ),
);

const passwordField = (
  h: Html.H<Message>,
  kind: typeof PasswordField.Type,
  model: Model,
) => {
  const first = kind === "password";
  const id = first ? passwordId : confirmationId;
  const label = first
    ? "Vault master password"
    : "Confirm vault master password";
  const error = model.error?.field === kind ? model.error.message : null;
  const errorId = `${id}-error`;
  const description = [first ? helpId : null, error ? errorId : null]
    .filter(Boolean)
    .join(" ");
  return h.div.class("vault-setup-field").children(
    field(
      h,
      label,
      h.input.class(inputClassName).attrs({
        id,
        type: "password",
        autocomplete: "new-password",
        minlength: String(vaultPasswordMinimum),
        maxlength: String(vaultPasswordMaximum),
        "aria-describedby": description || undefined,
        "aria-invalid": error ? "true" : undefined,
        required: "",
        readonly: model.pending ? "" : undefined,
        "data-slot": "input",
      }),
    ),
    alert(
      {
        message: error,
        messageId: errorId,
        severity: "error",
        announcement: "alert",
      },
      h,
    ),
  );
};

const VaultSetup = Html.component({
  name: "VaultSetup",
  props: Schema.Struct({ autoLock: VaultAutoLock }),
  model: Model,
  message: Message,
}).make({
  init: ($) =>
    $.set({
      status: null,
      pending: true,
      error: null,
      drawer: matchMedia(workspaceDrawerMedia).matches,
    }).run(Load.make()),
  update: {
    Requested: ($) =>
      $.model.pending || $.model.status
        ? $.model
        : $.evolve({ pending: true, error: null }).run(Load.make()),
    Submitted: ($) => {
      const { pending, status } = $.model;
      return pending || !status || status.initialized
        ? $.model
        : $.evolve({ pending: true, error: null }).run(
            Create.make({ kdfSalt: status.kdfSalt }),
          );
    },
    Loaded: ($, { status }) => $.evolve({ status, pending: false, error: null }),
    AlreadyInitialized: ($) =>
      $.evolve({
        status: { initialized: true },
        pending: false,
        error: {
          message:
            "A vault already exists. Use the master password chosen when it was created.",
        },
      }),
    Failed: ($, { error, reload, field }) =>
      $.evolve({
        status: reload ? null : $.model.status,
        pending: false,
        error: { message: error, ...(field ? { field } : {}) },
      }),
    ChangedViewport: ($, { drawer }) => $.evolve({ drawer }),
  },
  subscriptions: ({ model }) =>
    model.status?.initialized
      ? []
      : [
          HtmlSubscription.onMediaQuery(workspaceDrawerMedia, (drawer) =>
            Message.ChangedViewport({ drawer }),
          ),
        ],
  view: (h, model) => {
    const error = model.error && !model.error.field ? model.error.message : null;
    if (model.status?.initialized)
      return vaultReader(h).attrs({
        "data-auto-lock": h.props.autoLock,
        "data-setup-notice": error ?? undefined,
      });

    return h.div
      .class("workspace vault-workspace workspace-stacked")
      .attr("aria-busy", model.pending ? "true" : "false")
      .children(
        VaultWorkspaceHeader(h, {
          key: "header",
          props: { ...initialVaultHeader, drawer: model.drawer },
        }),
        h.div.class("workspace-sidebar"),
        h.div.class("workspace-list").children(
          h.div.class("workspace-results").children(
            h.div.class("vault-access-content").children(
              model.status
                ? [
                    h.h2("Set up your vault"),
                    h.p
                      .attr("id", helpId)
                      .children(
                        `Choose a separate master password with at least ${vaultPasswordMinimum} characters. You’ll need it to unlock your vault.`,
                      ),
                    h.form
                      .attrs({ id: formId, method: "post" })
                      .class("vault-setup-form")
                      .on("submit", Message.Submitted(), {
                        preventDefault: "always",
                      })
                      .children(
                        passwordField(h, "password", model),
                        passwordField(h, "confirmation", model),
                        button(h, {
                          props: {
                            type: model.pending ? "button" : "submit",
                            disabled: model.pending,
                            focusableWhenDisabled: true,
                          },
                        }).children(
                          model.pending ? "Creating vault…" : "Create vault",
                        ),
                      ),
                  ]
                : model.pending &&
                    h.p
                      .attr("role", "status")
                      .children("Checking vault status…"),
              alert(
                {
                  message: error,
                  severity: "error",
                  announcement: "alert",
                  action:
                    !model.status && !model.pending
                      ? button(h, {
                          variant: "outline",
                          size: "sm",
                          onPress: Message.Requested(),
                        }).children("Check vault status")
                      : undefined,
                },
                h,
              ),
            ),
          ),
        ),
      );
  },
});

const element = CustomElement.define({
  tag: "orumai-vault-setup",
  properties: { autoLock: VaultAutoLock },
  events: {},
});

export const registerVaultSetup = () => {
  if (customElements.get(element.tag)) return;
  BrowserHost.defineElement(element.tag, VaultSetup, {
    props: { autoLock: "navigation" },
  }).pipe(Layer.launch, Effect.runFork);
};

export const vaultSetup = <Message>(
  accountId: string,
  autoLock: VaultAutoLock,
  h: HtmlBuilder<Message>,
) => {
  const view = element.withMessage(h);
  return view([h.Key(accountId), view.AutoLock(autoLock)]);
};
