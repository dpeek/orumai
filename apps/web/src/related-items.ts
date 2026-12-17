import { Dialog } from "@orumai/ui";
import { Effect, Option, Schema, Stream } from "effect";
import { Command, Update } from "foldkit";
import { defineMessageUnion } from "foldkit/message";
import { ItemId, ItemSummary } from "./items-contract.ts";
import {
  ItemRelationEndpoints,
  ItemRelations,
  PrivateRelatedItem,
  PrivateRelatedItems,
  PrivateRelationOrigin,
  privateMailRelationsApi,
  itemRelationApi,
  itemRelationsApi,
} from "./item-relations-contract.ts";
import { ItemReference } from "./item-reference-contract.ts";
import {
  WorkspaceItemDetail,
  workspaceItemApi,
  workspaceRelationApi,
} from "./search-contract.ts";
import {
  ItemSource,
  ItemIndex,
  itemReadHeaders,
  itemsAccountHeader,
  itemsAccessHeader,
  itemCursor,
} from "./item-sync-contract.ts";
import { recheckItemAccess, refreshItems } from "./item-replica.ts";
import { replicaScope, scopeRevoked } from "./replica-scope.ts";
import {
  ItemQuerySessionExpired,
  queryItems,
  relatedItems,
} from "./item-query.ts";

const item = {
  accountId: Schema.String,
  id: Schema.String,
  source: Schema.optionalKey(ItemSource),
  privateOrigin: Schema.optionalKey(PrivateRelationOrigin),
};
const request = { request: Schema.String };
const RelatedItem = Schema.Union([PrivateRelatedItem, ItemSummary]);
const RelatedItems = Schema.Array(RelatedItem);
const RelatedKind = Schema.Union([
  ItemSummary.fields.kind,
  Schema.Literal("mail-conversation"),
]);
const Kind = Schema.NullOr(RelatedKind);
const scope = { kind: Schema.optionalKey(RelatedKind) };
const privateAccess = {
  endpoint: Schema.optionalKey(ItemReference),
  canWrite: Schema.optionalKey(Schema.Boolean),
};
export const Model = Schema.Struct({
  ...item,
  ...privateAccess,
  items: Schema.NullOr(RelatedItems),
  indexed: Schema.Boolean,
  load: Schema.NullOr(Schema.String),
  loadError: Schema.Boolean,
  dialog: Dialog.Model,
  kind: Kind,
  query: Schema.String,
  search: Schema.NullOr(Schema.String),
  searchError: Schema.Boolean,
  matches: Schema.NullOr(RelatedItems),
  write: Schema.NullOr(Schema.String),
  writeError: Schema.NullOr(Schema.String),
});
export type Model = typeof Model.Type;
export const init = (
  accountId: string,
  id: string,
  source?: ItemSource,
  privateOrigin?: PrivateRelationOrigin,
): Model => ({
  ...(source ? { source } : {}),
  ...(privateOrigin ? { privateOrigin } : {}),
  accountId,
  id,
  items: null,
  indexed: false,
  load: null,
  loadError: false,
  dialog: Dialog.init({
    id: `related-dialog-${privateOrigin ? "private-" : ""}${id}`,
  }),
  kind: null,
  query: "",
  search: null,
  searchError: false,
  matches: null,
  write: null,
  writeError: null,
});

export const Message = defineMessageUnion({
  Refresh: {},
  Add: scope,
  GotDialog: { message: Dialog.Message },
  ChangedQuery: { query: Schema.String },
  Found: { ...request, items: Schema.NullOr(RelatedItems) },
  Link: { id: ItemId },
  Unlink: { id: ItemId, ...scope },
  Saved: { ...request, success: Schema.Boolean },
  Loaded: { ...request, ...privateAccess, items: Schema.NullOr(RelatedItems) },
  Unavailable: request,
  SessionExpired: request,
});
export type Message = typeof Message.Type;

export const queryDependencies = {
  accountId: Schema.String,
  search: Schema.NullOr(Schema.String),
  query: Schema.String,
  sourceId: Schema.String,
  source: Schema.optionalKey(ItemSource),
  privateOrigin: Schema.optionalKey(PrivateRelationOrigin),
  kind: Kind,
  excludeIds: Schema.Array(ItemId),
  index: Schema.NullOr(ItemIndex),
};

const privateRequest = (
  accountId: string,
  source: ItemSource,
  method: "POST" | "PUT" | "DELETE",
  body: unknown,
  signal: AbortSignal,
) =>
  fetch(privateMailRelationsApi, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    method,
    cache: "no-store",
    headers: {
      "content-type": "application/json",
      "x-effect-auth-csrf": "1",
      [itemsAccountHeader]: accountId,
      [itemsAccessHeader]: itemCursor(source, 0),
    },
    body: JSON.stringify(body),
  });

const readPrivate = async (
  accountId: string,
  source: ItemSource,
  body: unknown,
  signal: AbortSignal,
) => {
  const scope = replicaScope(accountId, source);
  if (scopeRevoked(scope)) return null;
  const response = await privateRequest(
    accountId,
    source,
    "POST",
    body,
    signal,
  );
  if (response.status === 401 || response.status === 403)
    throw new ItemQuerySessionExpired();
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Related items unavailable");
  const payload: unknown = await response.json();
  return scopeRevoked(scope)
    ? null
    : Schema.decodeUnknownSync(PrivateRelatedItems)(payload);
};

// Changing the input or closing the picker interrupts the previous query.
export const searchItems = ({
  search,
  source,
  privateOrigin,
  ...args
}: Schema.Struct.Type<typeof queryDependencies>) =>
  search === null
    ? Stream.empty
    : Stream.fromEffect(
        Effect.tryPromise(async (signal) => {
          if (privateOrigin && source) {
            const result = await readPrivate(
              args.accountId,
              source,
              { origin: privateOrigin, query: args.query },
              signal,
            );
            return Message.Found({
              request: search,
              items: result?.items ?? [],
            });
          }
          const scope = source && replicaScope(args.accountId, source);
          const items = await queryItems({
            ...args,
            kind: args.kind === "mail-conversation" ? null : args.kind,
            ...(source
              ? {
                  access: source,
                  workspace: {
                    id: source.workspaceId,
                    name: source.name ?? "",
                    initial: source.initial,
                  },
                }
              : {}),
            signal,
          });
          if (scope && scopeRevoked(scope))
            throw new Error("Workspace access changed");
          return Message.Found({ request: search, items });
        }).pipe(
          Effect.delay(!args.index && args.query ? 180 : 0),
          Effect.catch((error) =>
            Effect.succeed(
              error.cause instanceof ItemQuerySessionExpired
                ? Message.SessionExpired({ request: search })
                : Message.Found({ request: search, items: null }),
            ),
          ),
        ),
      );

export const choices = (model: Model) => {
  if (model.privateOrigin && (!model.items || !model.canWrite)) return [];
  const excluded = new Set(model.items?.map(({ id }) => id));
  excluded.add(model.id);
  return (
    model.matches?.filter(
      ({ id, kind }) =>
        (!model.kind || model.kind === kind) && !excluded.has(id),
    ) ?? []
  );
};

const Load = Command.define("LoadRelatedItems", {
  args: { ...item, ...request },
  messages: [Message.Loaded, Message.Unavailable, Message.SessionExpired],
  execute: ({ id, accountId, request, source, privateOrigin }) =>
    Effect.tryPromise(async (signal) => {
      if (privateOrigin && source) {
        const result = await readPrivate(
          accountId,
          source,
          { origin: privateOrigin },
          signal,
        );
        return result
          ? Message.Loaded({
              request,
              items: result.items,
              endpoint: result.origin,
              canWrite: result.canWrite,
            })
          : Message.Unavailable({ request });
      }
      const scope = source && replicaScope(accountId, source);
      const response = await fetch(
        source
          ? workspaceItemApi(source.workspaceId, id)
          : itemRelationsApi(id),
        {
          signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
          cache: "no-store",
          headers: {
            ...itemReadHeaders,
            [itemsAccountHeader]: accountId,
            ...(source ? { [itemsAccessHeader]: itemCursor(source, 0) } : {}),
          },
        },
      );
      if (response.status === 401 || response.status === 403)
        return Message.SessionExpired({ request });
      if (source && response.status === 404) {
        recheckItemAccess(accountId, source.workspaceId);
        return Message.Unavailable({ request });
      }
      if (!response.ok) throw new Error("Could not load related items");
      const payload: unknown = await response.json();
      if (scope && scopeRevoked(scope)) return Message.Unavailable({ request });
      const detail =
        source && Schema.decodeUnknownSync(WorkspaceItemDetail)(payload);
      if (
        detail &&
        (!detail.canEdit ||
          detail.item.id !== id ||
          detail.item.workspaceId !== source.workspaceId)
      )
        return Message.Unavailable({ request });
      return Message.Loaded({
        request,
        items: detail
          ? detail.related
          : Schema.decodeUnknownSync(ItemRelations)(payload),
      });
    }).pipe(
      Effect.catch((error) =>
        Effect.succeed(
          error.cause instanceof ItemQuerySessionExpired
            ? Message.SessionExpired({ request })
            : Message.Loaded({ request, items: null }),
        ),
      ),
    ),
});

export const linkButtonId = (id: string, kind?: Model["kind"]) =>
  `link-${kind ?? "item"}-${id}`;
export const unlinkButtonId = (id: string, target: string) =>
  `unlink-${id}-${target}`;

const Save = Command.define("SaveItemRelation", {
  args: {
    ...item,
    ...request,
    target: ItemId,
    linked: Schema.Boolean,
    kind: Kind,
    endpoints: Schema.optionalKey(ItemRelationEndpoints),
  },
  messages: [Message.Saved, Message.SessionExpired],
  execute: ({
    id,
    accountId,
    source,
    target,
    linked,
    request,
    kind,
    endpoints,
  }) =>
    Effect.tryPromise(async (signal) => {
      const path = source
        ? workspaceRelationApi(source.workspaceId, id, "related", target)
        : itemRelationApi(id, target);
      const method = linked ? "PUT" : "DELETE";
      const response =
        endpoints && source
          ? await privateRequest(accountId, source, method, endpoints, signal)
          : await fetch(path, {
              signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
              method,
              headers: {
                [itemsAccountHeader]: accountId,
                ...(source
                  ? { [itemsAccessHeader]: itemCursor(source, 0) }
                  : {}),
                "x-effect-auth-csrf": "1",
              },
            });
      if (response.status === 401 || response.status === 403)
        return Message.SessionExpired({ request });
      if (!endpoints) {
        if (source && response.status === 404)
          recheckItemAccess(accountId, source.workspaceId);
        refreshItems(accountId);
      }
      if (
        response.ok &&
        !linked &&
        document.activeElement?.id === unlinkButtonId(id, target)
      )
        document
          .getElementById(linkButtonId(id, kind))
          ?.focus({ preventScroll: true });
      return Message.Saved({ request, success: response.ok });
    }).pipe(
      Effect.orElseSucceed(() => Message.Saved({ request, success: false })),
    ),
});

export const toDialog = (message: typeof Dialog.Message.Type) =>
  Message.GotDialog({ message });
const foldDialog = Update.foldChild({
  update: Dialog.update,
  read: (model: Model) => Option.some(model.dialog),
  write: (model, dialog) =>
    dialog.isOpen
      ? { ...model, dialog }
      : {
          ...model,
          dialog,
          kind: null,
          search: null,
          matches: null,
          writeError: null,
        },
  toParentMessage: toDialog,
  foldOutMessage: () => (model) => ({ model }),
});

type Result = Update.ReturnWithOutMessage<Model, Message, "session-expired">;
const startSearch = () => ({
  search: crypto.randomUUID(),
  searchError: false,
  matches: null,
});

// A confirmed index supersedes both the single-record fallback and any
// in-flight picker request, even when the dialog stays open.
export const receiveItemIndex = (model: Model, index: ItemIndex): Model => ({
  ...model,
  indexed: true,
  items: relatedItems(index, model.id),
  load: null,
  loadError: false,
  search: model.dialog.isOpen ? crypto.randomUUID() : null,
});

const refresh = (model: Model): Update.Return<Model, Message> => {
  const load = crypto.randomUUID();
  return {
    model: {
      ...model,
      indexed: false,
      load,
      loadError: false,
      // Private rows only come from the current online read.
      ...(model.privateOrigin ? { items: null, matches: null } : {}),
      ...(model.dialog.isOpen
        ? { search: crypto.randomUUID() }
        : { search: null, matches: null }),
    },
    commands: [
      Load({
        id: model.id,
        accountId: model.accountId,
        request: load,
        ...(model.source ? { source: model.source } : {}),
        ...(model.privateOrigin ? { privateOrigin: model.privateOrigin } : {}),
      }),
    ],
  };
};

const save = (
  model: Model,
  target: string,
  linked: boolean,
  kind: Model["kind"] = null,
): Result => {
  if (model.write || !model.items || (linked && !model.dialog.isOpen))
    return { model };
  const row = (linked ? choices(model) : model.items).find(
    (row) => row.id === target && (!kind || row.kind === kind),
  );
  if (!row) return { model };
  const endpoints =
    model.privateOrigin &&
    model.canWrite &&
    model.endpoint &&
    "reference" in row &&
    (linked || row.canUnlink)
      ? { source: model.endpoint, target: row.reference }
      : undefined;
  if (model.privateOrigin && !endpoints) return { model };
  const write = crypto.randomUUID();
  return {
    model: { ...model, write, writeError: null, load: null },
    commands: [
      Save({
        id: model.id,
        accountId: model.accountId,
        ...(model.source ? { source: model.source } : {}),
        target,
        ...(endpoints ? { endpoints } : {}),
        linked,
        kind,
        request: write,
      }),
    ],
  };
};

export const update = (model: Model, message: Message): Result =>
  Message.match<Result>(message, {
    Refresh: () =>
      model.write ? { model: { ...model, indexed: false } } : refresh(model),
    Add: ({ kind }) =>
      !model.items ||
      model.write ||
      model.dialog.isOpen ||
      (model.privateOrigin && !model.canWrite)
        ? { model }
        : foldDialog(
            {
              ...model,
              kind: kind ?? null,
              query: "",
              ...startSearch(),
              writeError: null,
            },
            Dialog.Message.RequestedOpen(),
          ),
    GotDialog: ({ message }) => {
      if (model.write && message._tag === "RequestedClose") return { model };
      return foldDialog(model, message);
    },
    ChangedQuery: ({ query }) =>
      !model.dialog.isOpen || model.write || query === model.query
        ? { model }
        : { model: { ...model, query, ...startSearch(), writeError: null } },
    Found: ({ request, items }) =>
      request !== model.search
        ? { model }
        : {
            model: { ...model, searchError: items === null, matches: items },
          },
    Link: ({ id }) => save(model, id, true),
    Unlink: ({ id, kind }) => save(model, id, false, kind),
    Saved: ({ request, success }) => {
      if (request !== model.write) return { model };
      const next = {
        ...model,
        write: null,
        writeError: success
          ? null
          : model.dialog.isOpen
            ? "Could not link this item. Try again."
            : "Could not unlink this item. Try again.",
      };
      return Update.combine<Model, Message>(next, [
        (current) =>
          success && current.dialog.isOpen
            ? foldDialog(current, Dialog.Message.RequestedClose())
            : { model: current },
        (current) => (current.indexed ? { model: current } : refresh(current)),
      ]);
    },
    Loaded: ({ request, items, endpoint, canWrite }) =>
      request !== model.load
        ? { model }
        : {
            model: {
              ...model,
              load: null,
              loadError: items === null,
              items: model.privateOrigin ? items : (items ?? model.items),
              ...(endpoint ? { endpoint, canWrite } : {}),
            },
          },
    Unavailable: ({ request }) =>
      request === model.load
        ? {
            model: {
              ...init(
                model.accountId,
                model.id,
                model.source,
                model.privateOrigin,
              ),
              loadError: !model.privateOrigin,
            },
          }
        : { model },
    SessionExpired: ({ request }) =>
      [model.load, model.write, model.search].includes(request)
        ? { model, outMessage: "session-expired" }
        : { model },
  });
