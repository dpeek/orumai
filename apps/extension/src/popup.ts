import { appName, defaultServerUrl, workspacePath } from "@orumai/core";
import { currentExtensionPath } from "@orumai/core/extension-auth";
import { linkDestinationPath, LinkDestination, linksPath, SaveLink } from "@orumai/core/links";
import { alert } from "@orumai/ui/alert";
import { buttonClassName } from "@orumai/ui/button";
import { Effect, Layer, Queue, Schema, Stream } from "effect";
import { Command, Head, Mount, UiSchema } from "effect/ui";
import { BrowserHost, Html } from "effect/ui/html";
import { Button } from "effect/ui/kit";
import {
  clearConnection,
  connect,
  connectionStatus,
  readConnection,
  serverRequest,
} from "./access.ts";
import { mountVaultPopup } from "./vault.ts";

const Status = Schema.Literals([
  "disconnected",
  "pending",
  "connected",
  "links-only",
]);
const Model = Schema.Struct({
  status: Schema.NullOr(Status),
  busy: Schema.Boolean,
  notice: Schema.String,
  error: Schema.String,
});

const Message = UiSchema.TaggedEnum({
  Checked: { status: Status },
  ClickedConnect: {},
  ClickedCheck: {},
  ClickedSave: {},
  ClickedDisconnect: {},
  OpenedApproval: {},
  Saved: {},
  Disconnected: {},
  LostAccess: {},
  Failed: { error: Schema.String },
});
type Message = typeof Message.Type;

const failed = (error: string) => () =>
  Effect.succeed(Message.Failed({ error }));
const validLink = Schema.is(SaveLink);

const MountVault = Mount.makeStream(
  "MountExtensionVault",
  {},
  (element: HTMLElement) =>
    Stream.callback<ReturnType<typeof Message.LostAccess>>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() =>
          mountVaultPopup(element, () => {
            Queue.offerUnsafe(queue, Message.LostAccess());
          }),
        ),
        (unmount) => Effect.sync(unmount),
      ),
    ),
);

const Check = Command.make("CheckExtensionAccess", {}, () =>
  Effect.tryPromise(async (signal) =>
    Message.Checked({ status: await connectionStatus(signal) }),
  ).pipe(Effect.catch(failed("Could not check the connection. Try again."))),
);

const Connect = Command.make("OpenExtensionApproval", {}, () =>
  Effect.tryPromise(async () => {
    await connect();
    return Message.OpenedApproval();
  }).pipe(Effect.catch(failed("Could not open Orumai. Try again."))),
);

const Save = Command.make("SaveCurrentTab", {}, () =>
  Effect.tryPromise(async (signal) => {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });
    const input = { url: tab?.url };
    if (!validLink(input))
      return Message.Failed({
        error: "Open an HTTP or HTTPS page to save it.",
      });

    const connection = await readConnection();
    if (!connection) return Message.LostAccess();
    const preflight = await serverRequest(
      linkDestinationPath,
      connection.secret,
      {},
      signal,
    );
    if (preflight.status === 401) {
      await clearConnection(connection);
      return Message.LostAccess();
    }
    if (preflight.status === 422) {
      return Message.Failed({
        error:
          "A private workspace is unavailable. Open Orumai to choose where to save the link.",
      });
    }
    if (!preflight.ok) throw new Error("Destination unavailable");
    const { workspaceId } = Schema.decodeUnknownSync(LinkDestination)(
      await preflight.json(),
    );
    const response = await serverRequest(
      linksPath,
      connection.secret,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...input, workspaceId }),
      },
      signal,
    );
    if (response.status === 401) {
      await clearConnection(connection);
      return Message.LostAccess();
    }
    if (response.status === 422)
      return Message.Failed({
        error:
          "Workspace access or audience changed. Open Orumai to review the destination.",
      });
    if (response.status !== 201) throw new Error("Save failed");
    return Message.Saved();
  }).pipe(
    Effect.catch(
      failed(
        "Could not confirm the save. Check your Orumai links before trying again.",
      ),
    ),
  ),
);

const Disconnect = Command.make("DisconnectExtension", {}, () =>
  Effect.tryPromise(async (signal) => {
    const connection = await readConnection();
    if (connection) {
      const response = await serverRequest(
        currentExtensionPath,
        connection.secret,
        { method: "DELETE" },
        signal,
      );
      if (response.status !== 204 && response.status !== 401)
        throw new Error("Disconnect failed");
      await clearConnection(connection);
    }
    return Message.Disconnected();
  }).pipe(Effect.catch(failed("Could not disconnect. Try again."))),
);

const working = { busy: true, notice: "", error: "" };

const Popup = Html.component({
  name: "ExtensionPopup",
  model: Model,
  message: Message,
}).make({
  init: ($) => $.set({ status: null, ...working }).run(Check.make()),
  update: {
    Checked: ($, { status }) => $.evolve({ status, busy: false }),
    ClickedConnect: ($) =>
      $.model.busy ? $.model : $.evolve(working).run(Connect.make()),
    ClickedCheck: ($) =>
      $.model.busy ? $.model : $.evolve(working).run(Check.make()),
    ClickedSave: ($) =>
      $.model.busy ? $.model : $.evolve(working).run(Save.make()),
    ClickedDisconnect: ($) =>
      $.model.busy ? $.model : $.evolve(working).run(Disconnect.make()),
    OpenedApproval: ($) => $.evolve({ status: "pending", busy: false }),
    Saved: ($) => $.evolve({ busy: false, notice: "Tab saved." }),
    Disconnected: ($) =>
      $.evolve({
        status: "disconnected",
        busy: false,
        notice: "Disconnected.",
      }),
    LostAccess: ($) =>
      $.evolve({
        status: "disconnected",
        busy: false,
        error: "Access expired or was revoked. Connect again.",
      }),
    Failed: ($, { error }) => $.evolve({ busy: false, error }),
  },
  head: () => [Head.title(appName)],
  view: (h, model) => {
    const action = (label: string, onPress: Message, secondary = false) =>
      Button(h, {
        props: { disabled: model.busy, focusableWhenDisabled: true },
        onPress,
      })
        .class(
          buttonClassName(secondary ? { variant: "outline", size: "sm" } : {}),
        )
        .attr("data-slot", "button")
        .children(label);

    const connected =
      model.status === "connected" || model.status === "links-only";
    return h.div(
      model.status === "connected" &&
        h.section
          .attrs({ id: "vault-root", "aria-labelledby": "vault-popup-heading" })
          .onMount(MountVault()),
      h.div
        .class(connected ? "link-actions connected-actions" : "link-actions")
        .children(
          connected
            ? [
                action("Save this tab", Message.ClickedSave(), model.status === "connected"),
                h.div.class("actions").children(
                  h.a
                    .attrs({
                      href: new URL(workspacePath, defaultServerUrl).href,
                      target: "_blank",
                      rel: "noopener noreferrer",
                    })
                    .children("Open Orumai"),
                  action("Disconnect", Message.ClickedDisconnect(), true),
                ),
              ]
            : model.status === "disconnected"
              ? action("Connect extension", Message.ClickedConnect())
              : model.status === "pending"
                ? [
                    h.p("Approve the connection in the Orumai tab."),
                    action("Check connection", Message.ClickedCheck()),
                  ]
                : model.busy
                  ? h.p.attr("role", "status").children("Checking connection…")
                  : action("Retry", Message.ClickedCheck()),
          alert(
            {
              message: model.notice || null,
              severity: "success",
              announcement: "status",
            },
            h,
          ),
          alert(
            {
              message: model.error || null,
              severity: "error",
              announcement: "alert",
            },
            h,
          ),
        ),
    );
  },
});

const root = document.getElementById("root");
if (root) {
  const controller = new AbortController();
  window.addEventListener("pagehide", () => controller.abort(), { once: true });
  Effect.runFork(Layer.launch(BrowserHost.mount(Popup, {}, root)), {
    signal: controller.signal,
  });
}
