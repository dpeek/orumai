import { vaultPath, workspacePath } from "@orumai/core";
import { alert, button } from "@orumai/ui";
import {
  ExtensionApproval,
  ExtensionRequestId,
  extensionAccessPath,
  extensionApprovalHash,
  extensionConnectionHash,
  extensionId,
  ExtensionScope,
  vaultExtensionApprovalHash,
} from "@orumai/core/extension-auth";
import { Effect, Schema } from "effect";
import { Command, Submodel, type Update } from "foldkit";
import { defineMessageUnion } from "foldkit/message";
import { linksPage } from "./links-client.ts";

export const Model = Schema.Struct({
  approvalId: Schema.NullOr(ExtensionRequestId),
  scope: Schema.NullOr(ExtensionScope),
  approved: Schema.Boolean,
  pending: Schema.Boolean,
  error: Schema.String,
});
type Model = typeof Model.Type;

export function initial(url: URL): Model {
  const hash = url.hash;
  const prefix = [
    extensionConnectionHash,
    extensionApprovalHash,
    vaultExtensionApprovalHash,
  ].find((candidate) => hash.startsWith(candidate));
  const id = prefix ? hash.slice(prefix.length) : null;
  return {
    approvalId: Schema.is(ExtensionRequestId)(id) ? id : null,
    scope:
      prefix === vaultExtensionApprovalHash
        ? "vault-read"
        : prefix === extensionApprovalHash
          ? "links"
          : null,
    approved: false,
    pending: false,
    error: "",
  };
}

export const Message = defineMessageUnion({
  RequestedApproval: { scope: ExtensionScope },
  Approved: {},
  Failed: { error: Schema.String },
});
type Message = typeof Message.Type;

const csrf = { "x-effect-auth-csrf": "1" };
const fail = (error: string) => () => Effect.succeed(Message.Failed({ error }));
const isApproval = Schema.is(ExtensionApproval);

const Approve = Command.define("ApproveChromeExtension", {
  args: { id: ExtensionRequestId, scope: ExtensionScope },
  messages: [Message.Approved, Message.Failed],
  execute: ({ id, scope }) =>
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
});

export const update = (model: Model, message: Message) => {
  const pending = { ...model, pending: true, error: "" };
  return Message.match<Update.Return<Model, Message>>(message, {
    RequestedApproval: ({ scope }) =>
      model.pending || !model.approvalId
        ? { model }
        : {
            model: pending,
            commands: [
              Approve({ id: model.approvalId, scope: model.scope ?? scope }),
            ],
          },
    Approved: () => ({
      model: { ...model, approvalId: null, approved: true, pending: false },
    }),
    Failed: ({ error }) => ({ model: { ...model, pending: false, error } }),
  });
};

type ViewInputs = { scope: typeof ExtensionScope.Type };

export const view = Submodel.defineView<Model, Message, ViewInputs>(
  (model, { scope }, h) => {
    const canSave = scope !== "vault-read";
    const canReadVault = scope !== "links";
    if (model.approved)
      return h.div(
        [],
        [
          h.p(
            [h.Role("status")],
            ["Extension connected. Return to Chrome to use it."],
          ),
          h.a(
            [h.Href(scope === "vault-read" ? vaultPath : linksPage)],
            [scope === "vault-read" ? "Open Vault" : "Open Links"],
          ),
        ],
      );
    return h.div(
      [],
      [
        h.section(
          [h.AriaLabelledBy("connection-permissions")],
          [
            h.h2([h.Id("connection-permissions")], ["Requested access"]),
            h.ul(
              [h.Class("connection-permissions")],
              [
                ...(canSave
                  ? [h.li([], ["Save links to your Orumai account."])]
                  : []),
                ...(canReadVault
                  ? [
                      h.li(
                        [],
                        [
                          "Read encrypted vault logins. Unlocking and matching happen in Chrome.",
                        ],
                      ),
                    ]
                  : []),
              ],
            ),
          ],
        ),
        h.p([], ["You can revoke access in Settings under Clients."]),
        alert(
          { message: model.error, severity: "error", announcement: "alert" },
          h,
        ),
        h.div(
          [h.Class("connection-actions")],
          [
            h.a(
              [
                h.Href(workspacePath),
                h.Class("connection-button connection-secondary"),
              ],
              ["Cancel"],
            ),
            button(
              {
                disabled: model.pending,
                focusableWhenDisabled: true,
                onClick: Message.RequestedApproval({ scope }),
                children: [
                  model.pending
                    ? "Connecting…"
                    : scope === "vault-read"
                      ? "Connect vault"
                      : "Connect extension",
                ],
              },
              h,
            ),
          ],
        ),
      ],
    );
  },
);
