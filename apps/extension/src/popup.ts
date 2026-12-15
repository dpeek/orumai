import { appName, defaultServerUrl, workspacePath } from "@orumai/core";
import { currentExtensionPath } from "@orumai/core/extension-auth";
import {
  linkDestinationPath,
  LinkDestination,
  linksPath,
  SaveLink,
} from "@orumai/core/links";
import { alert, button } from "@orumai/ui";
import { Effect, Queue, Schema, Stream } from "effect";
import { Command, Mount, Runtime, type Update } from "foldkit";
import type { Document, HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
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
type Model = typeof Model.Type;

const Message = defineMessageUnion({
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

const MountVault = Mount.defineStream("MountExtensionVault", {
  messages: [Message.LostAccess],
  execute: ({ element }) =>
    element instanceof HTMLElement
      ? Stream.callback<typeof Message.LostAccess.Type>((queue) =>
          Effect.acquireRelease(
            Effect.sync(() =>
              mountVaultPopup(element, () => {
                Queue.offerUnsafe(queue, Message.LostAccess());
              }),
            ),
            (unmount) => Effect.sync(unmount),
          ),
        )
      : Stream.empty,
});

const Check = Command.define("CheckExtensionAccess", {
  args: {},
  messages: [Message.Checked, Message.Failed],
  execute: () =>
    Effect.tryPromise(async (signal) =>
      Message.Checked({ status: await connectionStatus(signal) }),
    ).pipe(Effect.catch(failed("Could not check the connection. Try again."))),
});

const Connect = Command.define("OpenExtensionApproval", {
  args: {},
  messages: [Message.OpenedApproval, Message.Failed],
  execute: () =>
    Effect.tryPromise(async () => {
      await connect();
      return Message.OpenedApproval();
    }).pipe(Effect.catch(failed("Could not open Orumai. Try again."))),
});

const Save = Command.define("SaveCurrentTab", {
  args: {},
  messages: [Message.Saved, Message.LostAccess, Message.Failed],
  execute: () =>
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
});

const Disconnect = Command.define("DisconnectExtension", {
  args: {},
  messages: [Message.Disconnected, Message.Failed],
  execute: () =>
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
});

const init: Runtime.ApplicationInit<Model, Message> = () => ({
  model: { status: null, busy: true, notice: "", error: "" },
  commands: [Check({})],
});

const update = (model: Model, message: Message) => {
  const working = { ...model, busy: true, notice: "", error: "" };
  return Message.match<Update.Return<Model, Message>>(message, {
    Checked: ({ status }) => ({ model: { ...model, status, busy: false } }),
    ClickedConnect: () => ({ model: working, commands: [Connect({})] }),
    ClickedCheck: () => ({ model: working, commands: [Check({})] }),
    ClickedSave: () => ({ model: working, commands: [Save({})] }),
    ClickedDisconnect: () => ({ model: working, commands: [Disconnect({})] }),
    OpenedApproval: () => ({
      model: { ...model, status: "pending", busy: false },
    }),
    Saved: () => ({ model: { ...model, busy: false, notice: "Tab saved." } }),
    Disconnected: () => ({
      model: {
        ...model,
        status: "disconnected",
        busy: false,
        notice: "Disconnected.",
      },
    }),
    LostAccess: () => ({
      model: {
        ...model,
        status: "disconnected",
        busy: false,
        error: "Access expired or was revoked. Connect again.",
      },
    }),
    Failed: ({ error }) => ({ model: { ...model, busy: false, error } }),
  });
};

const view = (model: Model, h: HtmlBuilder<Message>): Document => {
  const action = (label: string, onClick: Message, secondary = false) =>
    button(
      {
        variant: secondary ? "outline" : "primary",
        ...(secondary ? { size: "sm" } : {}),
        disabled: model.busy,
        focusableWhenDisabled: true,
        onClick,
        children: [label],
      },
      h,
    );

  const connected =
    model.status === "connected" || model.status === "links-only";
  return {
    title: appName,
    body: h.div(
      [],
      [
        ...(model.status === "connected"
          ? [
              h.section(
                [
                  h.Id("vault-root"),
                  h.AriaLabelledBy("vault-popup-heading"),
                  h.OnMount(MountVault()),
                ],
                [],
              ),
            ]
          : []),
        h.div(
          [
            h.Class(
              connected ? "link-actions connected-actions" : "link-actions",
            ),
          ],
          [
            ...(connected
              ? [
                  action("Save this tab", Message.ClickedSave()),
                  h.div(
                    [h.Class("actions")],
                    [
                      h.a(
                        [
                          h.Href(new URL(workspacePath, defaultServerUrl).href),
                          h.Target("_blank"),
                          h.Rel("noopener noreferrer"),
                        ],
                        ["Open Orumai"],
                      ),
                      action("Disconnect", Message.ClickedDisconnect(), true),
                    ],
                  ),
                ]
              : model.status === "disconnected"
                ? [action("Connect extension", Message.ClickedConnect())]
                : model.status === "pending"
                  ? [
                      h.p([], ["Approve the connection in the Orumai tab."]),
                      action("Check connection", Message.ClickedCheck()),
                    ]
                  : model.busy
                    ? [h.p([h.Role("status")], ["Checking connection…"])]
                    : [action("Retry", Message.ClickedCheck())]),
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
          ],
        ),
      ],
    ),
  };
};

Runtime.run(
  Runtime.makeApplication({
    Model,
    init,
    update,
    view,
    container: document.getElementById("root"),
  }),
);
