import { vaultPath, workspacePath } from "@orumai/core";
import {
  ExtensionApproval,
  ExtensionRequestId,
  extensionAccessPath,
  extensionApprovalHash,
  extensionCodesConnectionHash,
  extensionConnectionHash,
  extensionId,
  ExtensionScope,
  vaultExtensionApprovalHash,
} from "@orumai/core/extension-auth";
import { alert, buttonElement as button, buttonClassName } from "@orumai/ui";
import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { linksPage } from "./items-contract.ts";

const Model = Schema.Struct({
  approved: Schema.Boolean,
  pending: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});

export function request(url: URL) {
  const hash = url.hash;
  const prefix = [
    extensionCodesConnectionHash,
    extensionConnectionHash,
    extensionApprovalHash,
    vaultExtensionApprovalHash,
  ].find((candidate) => hash.startsWith(candidate));
  const id = prefix ? hash.slice(prefix.length) : null;
  if (!Schema.is(ExtensionRequestId)(id)) return null;
  const scope: ExtensionScope | null =
    prefix === vaultExtensionApprovalHash
      ? "vault-read"
      : prefix === extensionApprovalHash
        ? "links"
        : null;
  return { id, scope, codes: prefix === extensionCodesConnectionHash };
}

const Message = UiSchema.TaggedEnum({
  RequestedApproval: {},
  Approved: {},
  Failed: { error: Schema.String },
});

const csrf = { "x-effect-auth-csrf": "1" };
const fail = (error: string) => () => Effect.succeed(Message.Failed({ error }));
const isApproval = Schema.is(ExtensionApproval);

const Approve = Command.make(
  "ApproveChromeExtension",
  { args: { id: ExtensionRequestId, scope: ExtensionScope } },
  ({ id, scope }) =>
    Effect.tryPromise(async (signal) => {
      const hash = window.location.hash;
      const runtime =
        typeof chrome === "undefined" ? undefined : chrome.runtime;
      if (!runtime?.sendMessage)
        return Message.Failed({
          error:
            "Open the connection page from the Orumai extension in Chrome.",
        });

      const approval = await new Promise<unknown>((resolve) => {
        runtime.sendMessage(
          extensionId,
          { type: "approve-oneapp-extension", id, scope },
          (value) => {
            resolve(runtime.lastError ? null : value);
          },
        );
      });
      if (
        !isApproval(approval) ||
        approval.id !== id ||
        (approval.scope ?? "links") !== scope
      ) {
        return Message.Failed({
          error:
            "This connection request is unavailable or expired. Open a new request from the extension.",
        });
      }

      const response = await fetch(extensionAccessPath, {
        method: "POST",
        headers: { ...csrf, "content-type": "application/json" },
        body: JSON.stringify(approval),
        signal,
      });
      if (response.status === 409)
        return Message.Failed({
          error:
            "This request has already been used. Check the connection in the extension.",
        });
      if (response.status === 401)
        return Message.Failed({
          error: "Your session expired. Reload the page to sign in.",
        });
      if (response.status !== 204)
        throw new Error("Could not approve the extension");
      if (window.location.hash === hash)
        window.history.replaceState(
          null,
          "",
          window.location.pathname + window.location.search,
        );
      return Message.Approved();
    }).pipe(
      Effect.catch(
        fail(
          "Could not connect the extension. Check the connection in Chrome before trying again.",
        ),
      ),
    ),
);

export const ExtensionAccess = Html.component({
  name: "ExtensionAccess",
  props: Schema.Struct({ id: ExtensionRequestId, scope: ExtensionScope }),
  model: Model,
  message: Message,
}).make({
  init: () => ({ approved: false, pending: false, error: null }),
  update: {
    RequestedApproval: ($) =>
      $.model.pending || $.model.approved
        ? $.model
        : $.evolve({ pending: true, error: null }).run(Approve.make($.props)),
    Approved: ($) => $.evolve({ approved: true, pending: false }),
    Failed: ($, { error }) => $.evolve({ pending: false, error }),
  },
  view: (h, model) => {
    const { scope } = h.props;
    const vault = scope === "vault-read";
    if (model.approved)
      return h.div(
        h.p
          .attr("role", "status")
          .children("Extension connected. Return to Chrome to use it."),
        h.a
          .attr("href", vault ? vaultPath : linksPage)
          .children(vault ? "Open Vault" : "Open Links"),
      );

    return h.div(
      h.section
        .attr("aria-labelledby", "connection-permissions")
        .children(
          h.h2.id("connection-permissions").children("Requested access"),
          h.ul
            .class("connection-permissions")
            .children(
              !vault && h.li("Save links to your Orumai account."),
              scope !== "links" &&
                h.li(
                  "Read encrypted vault logins. Unlocking and matching happen in Chrome.",
                ),
              scope === "links-vault-and-codes" &&
                h.li(
                  "Read encrypted authenticator setup keys to generate verification codes in Chrome.",
                ),
            ),
        ),
      h.p("You can revoke access in Settings under Clients."),
      alert(
        { message: model.error, severity: "error", announcement: "alert" },
        h,
      ),
      h.div.class("connection-actions").children(
        h.a
          .class(buttonClassName({ variant: "outline" }))
          .attrs({ href: workspacePath, "data-slot": "button" })
          .children("Cancel"),
        button(h, {
          props: { disabled: model.pending, focusableWhenDisabled: true },
          onPress: Message.RequestedApproval(),
        }).children(
          model.pending
            ? "Connecting…"
            : vault
              ? "Connect vault"
              : "Connect extension",
        ),
      ),
    );
  },
});
