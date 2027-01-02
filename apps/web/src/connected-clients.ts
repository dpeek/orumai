import { Html as BrowserHtml } from "effect/ui/html";
import {
  alert,
  buttonElement as button,
  empty,
  item,
  itemGroup,
  outlineIcon,
  spinner,
} from "@orumai/ui";
import { CliTokenList, cliTokensPath } from "@orumai/core/cli-auth";
import {
  ExtensionAccessList,
  extensionAccessPath,
} from "@orumai/core/extension-auth";
import { Effect, Exit, Schema, Scope } from "effect";
import { Command, UiSchema } from "effect/ui";
import { BrowserHost, Html } from "effect/ui/html";

import { Notification } from "./notifications.ts";
import {
  BitwardenDeviceList,
  bitwardenDevicesPath,
} from "./bitwarden-device-contract.ts";
import {
  codexClientId,
  isCodexMetadataId,
  McpGrantList,
  mcpGrantsPath,
} from "./mcp-access-contract.ts";

const ClientType = Schema.Literals(["CLI", "Extension", "MCP", "Bitwarden"]);
type ClientType = typeof ClientType.Type;
const ConnectionKey = { type: ClientType, id: Schema.String };
const Connection = Schema.Struct({
  ...ConnectionKey,
  name: Schema.String,
  createdAt: Schema.Int,
});
type Connection = typeof Connection.Type;
const Connections = Schema.Array(Connection);
const ClientTypes = Schema.Array(ClientType);

const Model = Schema.Struct({
  connections: Schema.NullOr(Connections),
  unavailable: ClientTypes,
  request: Schema.NullOr(
    Schema.Union([
      Schema.TaggedStruct("Load", {}),
      Schema.TaggedStruct("Revoke", {
        connection: Connection,
      }),
    ]),
  ),
  error: Schema.NullOr(Schema.String),
});

export const Message = UiSchema.TaggedEnum({
  Requested: {},
  Loaded: { connections: Connections, unavailable: ClientTypes },
  RequestedRevocation: ConnectionKey,
  Revoked: {},
  RevokeFailed: {},
  SessionExpired: {},
});
const outcomeFields = {
  Busy: { busy: Schema.Boolean },
  Notify: { notification: Notification },
  DismissNotification: { key: Schema.String },
  SessionExpired: {},
};
export const Outcome = UiSchema.TaggedEnum(outcomeFields);
const Events = UiSchema.TaggedEnum({
  ...outcomeFields,
  RecoverFocus: { from: Schema.String, to: Schema.String },
});
const Props = Schema.Struct({
  visible: Schema.Boolean,
  allowBitwarden: Schema.Boolean,
  disabled: Schema.Boolean,
});
type Props = typeof Props.Type;

const notificationKey = (connection: Connection) =>
  `client-revoke:${connection.type}:${connection.id}`;
const sectionId = "connected-clients-content";
const retryId = "connected-clients-retry";
const revokeId = ({ type, id }: Pick<Connection, "type" | "id">) =>
  `client-revoke-${type}-${id}`;

const paths = {
  CLI: cliTokensPath,
  Extension: extensionAccessPath,
  MCP: mcpGrantsPath,
  Bitwarden: bitwardenDevicesPath,
};

const readConnections = async (
  type: ClientType,
  signal: AbortSignal,
): Promise<readonly Connection[]> => {
  const response = await fetch(paths[type], { cache: "no-store", signal });
  if (!response.ok) throw new Error(`Could not load ${type} connections`);
  const body: unknown = await response.json();
  switch (type) {
    case "CLI":
      return Schema.decodeUnknownSync(CliTokenList)(body).map(
        ({ id, createdAt, label }) => ({ id, createdAt, type, name: label }),
      );
    case "Extension":
      return Schema.decodeUnknownSync(ExtensionAccessList)(body).map(
        ({ id, createdAt, scope }) => ({
          id,
          createdAt,
          type,
          name:
            scope === "vault-read"
              ? "Chrome extension · Vault logins"
              : scope === "links-vault-and-codes"
                ? "Chrome extension · Links, Vault and codes"
                : scope === "links-and-vault"
                  ? "Chrome extension · Links and Vault"
                  : "Chrome extension",
        }),
      );
    case "MCP":
      return Schema.decodeUnknownSync(McpGrantList)(body).map(
        ({ id, createdAt, clientId }) => ({
          id,
          createdAt,
          type,
          name:
            clientId === codexClientId || isCodexMetadataId(clientId)
              ? "Codex"
              : clientId,
        }),
      );
    case "Bitwarden":
      return Schema.decodeUnknownSync(BitwardenDeviceList)(body).map(
        ({ id, name, createdAt }) => ({
          id,
          createdAt,
          type,
          name: `${name} · ${id.slice(-8).toUpperCase()}`,
        }),
      );
  }
};

export const Load = Command.make(
  "LoadConnectedClients",
  { args: { allowBitwarden: Schema.Boolean } },
  ({ allowBitwarden }) =>
    Effect.promise(async (signal) => {
      const results = await Promise.all(
        ClientType.literals
          .filter((type) => allowBitwarden || type !== "Bitwarden")
          .map((type) =>
            readConnections(type, signal).then(
              (connections) => ({ type, connections }),
              () => ({ type, connections: null }),
            ),
          ),
      );
      const connections: Connection[] = [];
      const unavailable: ClientType[] = [];
      for (const result of results) {
        if (result.connections) connections.push(...result.connections);
        else unavailable.push(result.type);
      }
      return Message.Loaded({ connections, unavailable });
    }),
);

export const Revoke = Command.make(
  "RevokeConnectedClient",
  { args: ConnectionKey },
  ({ type, id }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(`${paths[type]}/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { "x-effect-auth-csrf": "1" },
        signal,
      });
      if (response.status === 401) return Message.SessionExpired();
      return response.status === 204
        ? Message.Revoked()
        : Message.RevokeFailed();
    }).pipe(Effect.catch(() => Effect.succeed(Message.RevokeFailed()))),
);

const clientIcons = {
  CLI: ["m5 7 5 5-5 5m8 0h6"],
  Extension: ["M3 5h18v14H3zM3 9h18m-14 6h6"],
  MCP: ["M4 8h16v8H4zm4 4h2m4 0h2M12 4v4m0 8v4"],
  Bitwarden: ["M12 22s7-3 7-9V5l-7-3-7 3v8c0 6 7 9 7 9Z"],
} satisfies Record<ClientType, readonly string[]>;

export const ConnectedClients = Html.component({
  name: "ConnectedClients",
  props: Props,
  model: Model,
  message: Message,
  events: Events,
}).make({
  init: () => ({
    connections: null,
    unavailable: [],
    request: null,
    error: null,
  }),
  update: {
    Requested: ($) =>
      $.model.request
        ? $.model
        : $.evolve({ request: { _tag: "Load" }, error: null })
            .emit(Events.Busy({ busy: true }))
            .run(Load.make({ allowBitwarden: $.props.allowBitwarden })),
    Loaded: ($, { connections, unavailable }) => {
      const sorted = [
        ...connections,
        ...($.model.connections ?? []).filter(({ type }) =>
          unavailable.includes(type),
        ),
      ].sort((a, b) => b.createdAt - a.createdAt);
      const result = $.evolve({
        connections: sorted,
        unavailable,
        request: null,
      }).emit(Events.Busy({ busy: false }));
      return $.props.visible &&
        $.model.unavailable.length > 0 &&
        unavailable.length === 0
        ? result.emit(
            Events.RecoverFocus({
              from: retryId,
              to: sorted[0] ? revokeId(sorted[0]) : sectionId,
            }),
          )
        : result;
    },
    RequestedRevocation: ($, { type, id }) => {
      if ($.model.request || $.props.disabled) return $.model;
      const connection = $.model.connections?.find(
        (item) => item.type === type && item.id === id,
      );
      return connection
        ? $.evolve({ request: { _tag: "Revoke", connection }, error: null })
            .emit(Events.Busy({ busy: true }))
            .run(Revoke.make({ type, id }))
        : $.model;
    },
    Revoked: ($) => {
      const { connections, request, unavailable } = $.model;
      if (request?._tag !== "Revoke" || !connections) return $.model;
      const { connection } = request;
      const index = connections.findIndex(
        ({ type, id }) => type === connection.type && id === connection.id,
      );
      const remaining = connections.filter(
        ({ type, id }) => type !== connection.type || id !== connection.id,
      );
      const neighbor = remaining[index] ?? remaining.at(-1);
      const result = $.evolve({
        connections: remaining,
        request: null,
        error: null,
      })
        .emit(Events.Busy({ busy: false }))
        .emit(Events.DismissNotification({ key: notificationKey(connection) }));
      return $.props.visible
        ? result.emit(
            Events.RecoverFocus({
              from: revokeId(connection),
              to: neighbor
                ? revokeId(neighbor)
                : unavailable.length > 0
                  ? retryId
                  : sectionId,
            }),
          )
        : result;
    },
    RevokeFailed: ($) => {
      const { request } = $.model;
      if (request?._tag !== "Revoke") return $.model;
      const { connection } = request;
      const error = `Could not revoke ${connection.type} access. Try again.`;
      const key = notificationKey(connection);
      const { visible } = $.props;
      return $.evolve({ request: null, error: visible ? error : null })
        .emit(Events.Busy({ busy: false }))
        .emit(
          visible
            ? Events.DismissNotification({ key })
            : Events.Notify({
                notification: {
                  key,
                  variant: "Error",
                  title: error,
                  description: connection.name,
                },
              }),
        );
    },
    SessionExpired: ($) => $.emit(Events.SessionExpired()),
  },
  view: (h, { connections, unavailable, request, error }) => {
    const loadError =
      unavailable.length > 0
        ? `Could not load connections for ${unavailable.join(", ")}.`
        : null;
    const disabled = request !== null || h.props.disabled;
    return h.section
      .class("settings-section")
      .attrs({ id: sectionId, "aria-label": "Clients", tabindex: "-1" })
      .children(
        alert(
          {
            message: loadError,
            severity: "error",
            announcement: "alert",
            action: loadError
              ? button(h, {
                  size: "sm",
                  variant: "outline",
                  props: {
                    disabled,
                    focusableWhenDisabled: request?._tag === "Load",
                  },
                  onPress: Message.Requested(),
                })
                  .id(retryId)
                  .children("Retry")
              : undefined,
          },
          h,
        ),
        connections === null
          ? h.div
              .class("settings-loading")
              .children(spinner("Loading connected clients…", h))
          : connections.length > 0
            ? itemGroup(
                connections.map((connection) => {
                  const { type, id, name } = connection;
                  return item(
                    {
                      key: `client-${type}:${id}`,
                      title: name,
                      description: type,
                      media: h.span
                        .class("settings-client-icon")
                        .children(outlineIcon(h, clientIcons[type])),
                      action: button(h, {
                        size: "sm",
                        variant: "ghost",
                        props: {
                          disabled,
                          focusableWhenDisabled:
                            request?._tag === "Revoke" &&
                            request.connection.type === type &&
                            request.connection.id === id,
                        },
                        onPress: Message.RequestedRevocation({ type, id }),
                      })
                        .attrs({
                          id: revokeId(connection),
                          "aria-label": `Revoke ${name} access`,
                        })
                        .children("Revoke"),
                    },
                    h,
                  );
                }),
                h,
              )
            : !loadError &&
              empty(
                {
                  title: "No connected clients",
                  icon: outlineIcon(h, clientIcons.CLI),
                  description: h.span(
                    "Run ",
                    h.code("oru auth login"),
                    " to connect a CLI device.",
                  ),
                },
                h,
              ),
        alert({ message: error, severity: "error", announcement: "alert" }, h),
      );
  },
});

export const slotId = "connected-clients-slot";
export const host = BrowserHtml.customElement({
  tag: "orumai-connected-clients",
  properties: { config: Props },
  events: { outcome: Outcome },
});

const mount = (
  container: HTMLElement,
  props: Props,
  onOutcome: (outcome: typeof Outcome.Type) => void,
) => {
  const scope = Scope.makeUnsafe();
  const document = container.ownerDocument;
  const root = BrowserHost.mountEffect(ConnectedClients, props, container, {
    head: false,
    onEmit: (event) => {
      if (event._tag !== "RecoverFocus") {
        onOutcome(event);
        return;
      }
      const focused = document.activeElement;
      const slot = container.parentElement;
      if (!container.contains(focused) || focused?.id !== event.from) return;
      requestAnimationFrame(() => {
        if (
          !container.isConnected ||
          container.parentElement !== slot ||
          focused.isConnected ||
          document.activeElement !== document.body
        )
          return;
        const target = document.getElementById(event.to);
        if (container.contains(target)) target?.focus();
      });
    },
  }).pipe(Scope.provide(scope), Effect.runSync);
  return {
    update: (props: Props) => root.setProps(props),
    load: () => root.send(Message.Requested()),
    dispose: () => Effect.runFork(Scope.close(scope, Exit.void)),
  };
};

export const register = () => {
  if (customElements.get(host.tag)) return;
  customElements.define(
    host.tag,
    class extends HTMLElement {
      #config: Props | undefined;
      #content = document.createElement("div");
      #mount: ReturnType<typeof mount> | undefined;

      set config(config: Props) {
        const entering = config.visible && !this.#config?.visible;
        this.#config = config;
        this.#mount?.update(config);
        if (entering) queueMicrotask(() => this.#place());
      }

      connectedCallback() {
        queueMicrotask(() => this.#place());
      }

      disconnectedCallback() {
        this.#content.remove();
        this.#mount?.dispose();
        this.#mount = undefined;
      }

      #place() {
        const config = this.#config;
        if (!this.isConnected || !config?.visible || this.#content.isConnected)
          return;
        const slot = this.ownerDocument.getElementById(slotId);
        if (!slot) return;

        // The root lives for the signed-in session so a revoke can finish
        // and report its outcome even when the route's slot is removed.
        slot.append(this.#content);
        this.#mount ??= mount(this.#content, config, (outcome) => {
          this.dispatchEvent(new CustomEvent("outcome", { detail: outcome }));
        });
        this.#mount.load();
      }
    },
  );
};
