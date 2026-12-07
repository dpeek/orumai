import {
  alert,
  button,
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
import { Effect, Schema } from "effect";
import { Command, Render, Submodel, type Update } from "foldkit";
import { defineMessageUnion } from "foldkit/message";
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
const Connection = Schema.Struct({
  type: ClientType,
  id: Schema.String,
  name: Schema.String,
  createdAt: Schema.Int,
});
type Connection = typeof Connection.Type;
const Connections = Schema.Array(Connection);
const ClientTypes = Schema.Array(ClientType);

export const Model = Schema.Struct({
  allowBitwarden: Schema.Boolean,
  connections: Schema.NullOr(Connections),
  unavailable: ClientTypes,
  request: Schema.NullOr(
    Schema.Union([
      Schema.TaggedStruct("Load", { id: Schema.String }),
      Schema.TaggedStruct("Revoke", {
        id: Schema.String,
        connection: Connection,
      }),
    ]),
  ),
  error: Schema.String,
});
type Model = typeof Model.Type;

export const initial: Model = {
  allowBitwarden: true,
  connections: null,
  unavailable: [],
  request: null,
  error: "",
};

const ConnectionKey = { type: ClientType, id: Schema.String };
export const Message = defineMessageUnion({
  Requested: {},
  Loaded: {
    request: Schema.String,
    connections: Connections,
    unavailable: ClientTypes,
  },
  RequestedRevocation: ConnectionKey,
  Revoked: { ...ConnectionKey, request: Schema.String },
  Failed: { request: Schema.String, error: Schema.String },
  SessionExpired: { request: Schema.String },
  Focused: {},
});
type Message = typeof Message.Type;
export const OutMessage = defineMessageUnion({
  Notify: { notification: Notification },
  DismissNotification: { key: Schema.String },
  SessionExpired: {},
});
export type OutMessage = typeof OutMessage.Type;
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

const Load = Command.define("LoadConnectedClients", {
  args: { request: Schema.String, allowBitwarden: Schema.Boolean },
  messages: [Message.Loaded],
  execute: ({ request, allowBitwarden }) =>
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
      return Message.Loaded({ request, connections, unavailable });
    }),
});

const Revoke = Command.define("RevokeConnectedClient", {
  args: { ...ConnectionKey, request: Schema.String },
  messages: [Message.Revoked, Message.Failed, Message.SessionExpired],
  execute: ({ type, id, request }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(`${paths[type]}/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { "x-effect-auth-csrf": "1" },
        signal,
      });
      if (response.status === 401) return Message.SessionExpired({ request });
      if (response.status !== 204)
        throw new Error(`Could not revoke ${type} access`);
      return Message.Revoked({ type, id, request });
    }).pipe(
      Effect.catch(() =>
        Effect.succeed(
          Message.Failed({
            request,
            error: `Could not revoke ${type} access. Try again.`,
          }),
        ),
      ),
    ),
});

const RecoverFocus = Command.define("RecoverConnectedClientsFocus", {
  args: { id: Schema.String },
  messages: [Message.Focused],
  execute: ({ id }) =>
    Render.afterCommit.pipe(
      Effect.andThen(
        Effect.sync(() => {
          if (document.activeElement === document.body)
            document.getElementById(id)?.focus();
          return Message.Focused();
        }),
      ),
    ),
});

export const update = (model: Model, message: Message, visible = true) =>
  Message.match<Update.ReturnWithOutMessage<Model, Message, OutMessage>>(
    message,
    {
      Requested: () => {
        if (model.request) return { model };
        const request = crypto.randomUUID();
        return {
          model: {
            ...model,
            request: { _tag: "Load", id: request },
            error: "",
          },
          commands: [Load({ request, allowBitwarden: model.allowBitwarden })],
        };
      },
      Loaded: ({ request, connections, unavailable }) => {
        if (model.request?._tag !== "Load" || model.request.id !== request)
          return { model };
        const sorted = [
          ...connections,
          ...(model.connections ?? []).filter(({ type }) =>
            unavailable.includes(type),
          ),
        ].sort((a, b) => b.createdAt - a.createdAt);
        return {
          model: {
            ...model,
            connections: sorted,
            unavailable,
            request: null,
          },
          ...(visible &&
          model.unavailable.length > 0 &&
          unavailable.length === 0
            ? {
                commands: [
                  RecoverFocus({
                    id: sorted[0] ? revokeId(sorted[0]) : sectionId,
                  }),
                ],
              }
            : {}),
        };
      },
      RequestedRevocation: ({ type, id }) => {
        const connection = model.connections?.find(
          (item) => item.type === type && item.id === id,
        );
        if (model.request || !connection) return { model };
        const request = crypto.randomUUID();
        return {
          model: {
            ...model,
            request: { _tag: "Revoke", id: request, connection },
            error: "",
          },
          commands: [Revoke({ type, id, request })],
        };
      },
      Revoked: ({ request, type, id }) => {
        const pending = model.request;
        if (
          pending?._tag !== "Revoke" ||
          pending.id !== request ||
          pending.connection.type !== type ||
          pending.connection.id !== id
        )
          return { model };
        const connections = model.connections ?? [];
        const index = connections.findIndex(
          (item) => item.type === type && item.id === id,
        );
        const remaining = connections.filter(
          (item) => item.type !== type || item.id !== id,
        );
        const neighbor = remaining[index] ?? remaining.at(-1);
        return {
          model: {
            ...model,
            connections: remaining,
            request: null,
            error: "",
          },
          ...(visible
            ? {
                commands: [
                  RecoverFocus({
                    id: neighbor
                      ? revokeId(neighbor)
                      : model.unavailable.length > 0
                        ? retryId
                        : sectionId,
                  }),
                ],
              }
            : {}),
          outMessage: OutMessage.DismissNotification({
            key: notificationKey(pending.connection),
          }),
        };
      },
      Failed: ({ request, error }) => {
        const pending = model.request;
        if (pending?._tag !== "Revoke" || pending.id !== request)
          return { model };
        return {
          model: { ...model, request: null, error: visible ? error : "" },
          ...(visible
            ? {
                outMessage: OutMessage.DismissNotification({
                  key: notificationKey(pending.connection),
                }),
              }
            : {
                outMessage: OutMessage.Notify({
                  notification: {
                    key: notificationKey(pending.connection),
                    variant: "Error",
                    title: error,
                    description: pending.connection.name,
                  },
                }),
              }),
        };
      },
      SessionExpired: ({ request }) =>
        model.request?.id === request
          ? { model, outMessage: OutMessage.SessionExpired() }
          : { model },
      Focused: () => ({ model }),
    },
  );

const clientIcons = {
  CLI: ["m5 7 5 5-5 5m8 0h6"],
  Extension: ["M3 5h18v14H3zM3 9h18m-14 6h6"],
  MCP: ["M4 8h16v8H4zm4 4h2m4 0h2M12 4v4m0 8v4"],
  Bitwarden: ["M12 22s7-3 7-9V5l-7-3-7 3v8c0 6 7 9 7 9Z"],
} satisfies Record<ClientType, readonly string[]>;

export const view = Submodel.defineView<Model, Message>((model, h) => {
  const { connections, unavailable, request, error } = model;
  const loadError =
    unavailable.length > 0
      ? `Could not load connections for ${unavailable.join(", ")}.`
      : null;
  return h.section(
    [
      h.Class("settings-section"),
      h.AriaLabel("Clients"),
      h.Id(sectionId),
      h.Tabindex(-1),
    ],
    [
      alert(
        {
          message: loadError,
          severity: "error",
          announcement: "alert",
          action: loadError
            ? button(
                {
                  size: "sm",
                  variant: "outline",
                  disabled: request !== null,
                  focusableWhenDisabled: request?._tag === "Load",
                  attributes: [h.Id(retryId)],
                  onClick: Message.Requested(),
                  children: ["Retry"],
                },
                h,
              )
            : undefined,
        },
        h,
      ),
      connections === null
        ? h.div(
            [h.Class("settings-loading")],
            [spinner("Loading connected clients…", h)],
          )
        : connections.length > 0
          ? itemGroup(
              connections.map((connection) => {
                const { name, type, id } = connection;
                return item(
                  {
                    key: `client-${type}:${id}`,
                    title: name,
                    description: h.span([], [type]),
                    media: h.span(
                      [h.Class("settings-client-icon")],
                      [outlineIcon(h, clientIcons[type])],
                    ),
                    action: button(
                      {
                        size: "sm",
                        variant: "ghost",
                        disabled: request !== null,
                        focusableWhenDisabled:
                          request?._tag === "Revoke" &&
                          request.connection.type === type &&
                          request.connection.id === id,
                        ariaLabel: `Revoke ${name} access`,
                        attributes: [h.Id(revokeId(connection))],
                        onClick: Message.RequestedRevocation({ type, id }),
                        children: ["Revoke"],
                      },
                      h,
                    ),
                  },
                  h,
                );
              }),
              h,
            )
          : loadError
            ? h.empty
            : empty(
                {
                  title: "No connected clients",
                  icon: outlineIcon(h, clientIcons.CLI),
                  description: h.span(
                    [],
                    [
                      "Run ",
                      h.code([], ["oru auth login"]),
                      " to connect a CLI device.",
                    ],
                  ),
                },
                h,
              ),
      alert({ message: error, severity: "error", announcement: "alert" }, h),
    ],
  );
});
