import { CreationBinding } from "./creation-destination.ts";
import { Link, LinkList } from "@orumai/core/links";
import {
  alert,
  avatar,
  button,
  buttonClassName,
  collection,
  Dialog,
  empty,
  field,
  input,
  ItemActionMenu,
  linkIconPaths,
  navigationLinks,
  outlineIcon,
  trashIconPaths,
  visuallyHiddenStatus,
} from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import { Command, Dom, Render, Submodel, Update } from "foldkit";
import type { ChildAttribute, HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import { refreshItems } from "./item-replica.ts";
import { ItemId, savedLinkPath } from "./items-contract.ts";
import {
  deleteLink,
  linksPage,
  parseLinkInput,
  readLinks,
  saveLink,
} from "./links-client.ts";
import { orderSavedLinks } from "./links-contract.ts";
import type { ItemIndex } from "./item-sync-contract.ts";
import { Notification } from "./notifications.ts";
import { websiteIconHostname, websiteIconPath } from "./website-icon-host.ts";
import {
  type ScreenSwitcherInputs,
  screenHeader,
  workspace,
  workspaceListSkeleton,
} from "./workspace.ts";

export const creationUrlId = "create-link-url";
const creationErrorId = `${creationUrlId}-error`;
const actionsId = "saved-link-actions";
const filterId = "saved-links-filter";
const allLinksLabel = "All links";
const invalidUrl = "Enter a valid HTTP or HTTPS URL without credentials.";
export const openLinkIconPaths = [
  "M13 5h6v6m0-6-9 9m7-1v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h5",
];
export const copyUrlIconPaths = ["M9 9h10v10H9zM15 9V5H5v10h4"];
const actions = [
  { action: "open", label: "Open", iconPaths: openLinkIconPaths },
  { action: "copy", label: "Copy URL", iconPaths: copyUrlIconPaths },
  {
    action: "delete",
    label: "Delete",
    iconPaths: trashIconPaths,
    destructive: true,
  },
] as const;
const actionMenu = ItemActionMenu.create<(typeof actions)[number]["action"]>();
const ItemVersion = Schema.NullOr(Schema.Natural);
const Fallback = Schema.Struct({ links: LinkList, itemVersion: ItemVersion });
const ConfirmedWrite = Schema.Struct({
  id: Schema.String,
  value: Schema.NullOr(Link),
  itemVersion: ItemVersion,
});

export const Model = Schema.Struct({
  accountId: Schema.String,
  filter: Schema.String,
  // The normal list is derived from Soup. Keep only writes the feed hasn't
  // reached yet, and an HTTP snapshot if this account needs the fallback.
  pending: Schema.Array(ConfirmedWrite),
  fallback: Schema.NullOr(Fallback),
  load: Schema.NullOr(Schema.String),
  actions: ItemActionMenu.Model,
  creation: Schema.NullOr(
    Schema.Struct({
      url: Schema.String,
      validationError: Schema.NullOr(Schema.String),
      saveError: Schema.NullOr(Schema.String),
    }),
  ),
  request: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      kind: Schema.Literals(["create", "delete"]),
      linkId: Schema.NullOr(Schema.String),
    }),
  ),
  loadError: Schema.NullOr(Schema.String),
});
export type Model = typeof Model.Type;
export const initial: Model = {
  accountId: "",
  filter: "",
  pending: [],
  fallback: null,
  load: null,
  actions: ItemActionMenu.init(actionsId),
  creation: null,
  request: null,
  loadError: null,
};
export const Message = defineMessageUnion({
  Source: { failed: Schema.Boolean },
  Retried: {},
  Filtered: {
    value: Schema.String,
    restoreFocus: Schema.optional(Schema.Boolean),
  },
  LoadedFallback: { load: Schema.String, snapshot: Schema.NullOr(Fallback) },
  FallbackDenied: { load: Schema.String },
  OpenedCreate: {},
  EditedCreateUrl: { url: Schema.String },
  SubmittedCreate: {},
  SubmittedToWorkspace: {
    destination: CreationBinding,
    requestId: Schema.String,
  },
  ClosedCreate: {},
  RequestedDeletion: { id: Schema.String },
  GotActionMenu: { message: ItemActionMenu.Message },
  UnmountedLinks: {},
  OpenedSavedLink: {},
  RequestedCopyUrl: { url: Link.fields.url },
  CopiedUrl: { copied: Schema.Boolean },
  FocusedFilter: {},
  RecoveredDeletedLinkFocus: {},
  Saved: { request: Schema.String, link: Link, itemVersion: ItemVersion },
  Deleted: {
    request: Schema.String,
    id: Schema.String,
    itemVersion: ItemVersion,
  },
  Failed: { request: Schema.String, error: Schema.String },
  SessionExpired: { request: Schema.String },
  CompletedLinkAvatarImageMount: {},
});
export type Message = typeof Message.Type;
export const OutMessage = defineMessageUnion({
  Notify: { notification: Notification },
  DismissNotification: { key: Schema.String },
  Created: {},
  SessionExpired: {},
});
export type OutMessage = typeof OutMessage.Type;

const LoadFallback = Command.define("ReadSavedLinksFallback", {
  args: { accountId: Schema.String, load: Schema.String },
  messages: [Message.LoadedFallback, Message.FallbackDenied],
  execute: ({ accountId, load }) =>
    readLinks(accountId).pipe(
      Effect.timeout("10 seconds"),
      Effect.map((snapshot) =>
        snapshot
          ? Message.LoadedFallback({ load, snapshot })
          : Message.FallbackDenied({ load }),
      ),
      Effect.catch(() =>
        Effect.succeed(Message.LoadedFallback({ load, snapshot: null })),
      ),
    ),
});

const Save = Command.define("StoreLink", {
  args: {
    request: Schema.String,
    accountId: Schema.String,
    url: Schema.String,
    destination: Schema.optionalKey(CreationBinding),
    requestId: Schema.optionalKey(Schema.String),
  },
  messages: [Message.Saved, Message.SessionExpired, Message.Failed],
  execute: ({ request, accountId, url, destination, requestId }) =>
    saveLink(accountId, url, destination, requestId).pipe(
      Effect.map((result) => {
        if (result === null) return Message.SessionExpired({ request });
        refreshItems(accountId, destination);
        return Message.Saved({ request, ...result });
      }),
      Effect.catch(({ cause }) =>
        Effect.succeed(
          Message.Failed({
            request,
            error:
              cause instanceof Error
                ? cause.message
                : "Could not confirm the save. Reload to check your links.",
          }),
        ),
      ),
    ),
});
const Delete = Command.define("DeleteLink", {
  args: { request: Schema.String, accountId: Schema.String, id: Schema.String },
  messages: [Message.Deleted, Message.SessionExpired, Message.Failed],
  execute: ({ request, accountId, id }) =>
    deleteLink(accountId, id).pipe(
      Effect.map((result) => {
        if (result === null) return Message.SessionExpired({ request });
        refreshItems(accountId);
        return Message.Deleted({ request, id, ...result });
      }),
      Effect.catch(() =>
        Effect.succeed(
          Message.Failed({
            request,
            error: "Could not delete the link. Try again.",
          }),
        ),
      ),
    ),
});
const OpenSavedLink = Command.define("OpenSavedLink", {
  args: { id: Schema.String },
  messages: [Message.OpenedSavedLink],
  execute: ({ id }) =>
    Dom.clickElement(
      `#${CSS.escape(ItemActionMenu.rowLinkId(actionsId, id))}`,
    ).pipe(Effect.ignore, Effect.as(Message.OpenedSavedLink())),
});
const CopyUrl = Command.define("CopySavedLinkUrl", {
  args: { url: Schema.String },
  messages: [Message.CopiedUrl],
  execute: ({ url }) =>
    Effect.tryPromise(() => navigator.clipboard.writeText(url)).pipe(
      Effect.match({
        onSuccess: () => Message.CopiedUrl({ copied: true }),
        onFailure: () => Message.CopiedUrl({ copied: false }),
      }),
    ),
});
const FocusFilter = Command.define("FocusSavedLinksFilter", {
  messages: [Message.FocusedFilter],
  execute: Dom.focus(`#${filterId}`, { preventScroll: true }).pipe(
    Effect.ignore,
    Effect.as(Message.FocusedFilter()),
  ),
});
const RecoverDeletedLinkFocus = Command.define("RecoverDeletedLinkFocus", {
  args: { neighborId: Schema.NullOr(Schema.String) },
  messages: [Message.RecoveredDeletedLinkFocus],
  execute: ({ neighborId }) =>
    Render.afterCommit.pipe(
      Effect.andThen(
        Effect.sync(() => {
          // A pending delete may finish after the user has moved focus elsewhere.
          if (document.activeElement === document.body) {
            if (neighborId === null) {
              document
                .querySelector<HTMLElement>(
                  ".links-workspace .workspace-header",
                )
                ?.focus();
            } else {
              const trigger = document.getElementById(
                ItemActionMenu.triggerId(actionsId, neighborId),
              );
              const target = trigger?.getClientRects().length
                ? trigger
                : document.getElementById(
                    ItemActionMenu.rowLinkId(actionsId, neighborId),
                  );
              target?.focus();
            }
          }
          return Message.RecoveredDeletedLinkFocus();
        }),
      ),
    ),
});
const savedAtFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
export const savedLinkTime = <Message>(
  savedAt: number,
  h: HtmlBuilder<Message>,
) =>
  Number.isFinite(new Date(savedAt).getTime())
    ? h.time(
        [h.Datetime(new Date(savedAt).toISOString())],
        [savedAtFormat.format(savedAt)],
      )
    : h.empty;

type SavedLink = typeof Link.Type;
const validUrl = Schema.is(Link.fields.url);
const hasItem = Schema.is(ItemId);

// This is the complete Links list, independent of Search's 50-result limit.
// Never expose a partial projection as an empty account.
const indexedLinks = (index: ItemIndex | null): SavedLink[] | null => {
  if (!index?.linksComplete) return null;
  const links: SavedLink[] = [];
  for (const { kind, id, title, savedAt } of index.items) {
    if (kind !== "link") continue;
    if (
      savedAt === undefined ||
      !Number.isFinite(new Date(savedAt).getTime()) ||
      !validUrl(title)
    )
      return null;
    links.push({ id, url: title, savedAt });
  }
  return links;
};

const isAhead = (version: number | null, current: number | null) =>
  version === null || current === null || version > current;

export const linksFor = (model: Model, index: ItemIndex | null) => {
  const base = model.fallback?.links ?? indexedLinks(index);
  if (!base) return null;
  const version = model.fallback ? model.fallback.itemVersion : index!.version;
  if (!model.pending.length) return orderSavedLinks(base);
  const rows = new Map(base.map((link) => [link.id, link]));
  for (const { id, value, itemVersion } of model.pending) {
    if (!isAhead(itemVersion, version)) continue;
    if (value) rows.set(id, value);
    else rows.delete(id);
  }
  return orderSavedLinks(rows.values());
};

const visibleLinks = (filter: string, records: readonly SavedLink[] | null) => {
  const search = filter.trim().toLowerCase();
  return records?.filter(({ url }) => url.toLowerCase().includes(search)) ?? [];
};

const loadFallback = (model: Model): Update.Return<Model, Message> => {
  if (model.load) return { model };
  const load = crypto.randomUUID();
  return {
    model: { ...model, load, loadError: null },
    commands: [LoadFallback({ accountId: model.accountId, load })],
  };
};

const receiveSource = (
  model: Model,
  index: ItemIndex | null,
  failed: boolean,
): Update.Return<Model, Message> => {
  if (failed) return loadFallback(model);
  if (!index) return { model };
  const projected = indexedLinks(index);
  if (!projected) return loadFallback(model);
  // A legacy HTTP response has no comparable cursor. Keep its rows until
  // the index agrees or a subsequent HTTP read gives us a version.
  if (model.fallback && model.fallback.itemVersion === null) {
    const byId = new Map(projected.map((link) => [link.id, link]));
    if (
      byId.size !== model.fallback.links.length ||
      model.fallback.links.some(({ id, url, savedAt }) => {
        const row = byId.get(id);
        return row?.url !== url || row.savedAt !== savedAt;
      })
    )
      return loadFallback(model);
  }
  if (
    model.fallback?.itemVersion != null &&
    model.fallback.itemVersion > index.version
  )
    return { model };
  if (
    !model.pending.length &&
    !model.fallback &&
    !model.load &&
    !model.loadError
  )
    return { model };
  const pending = model.pending.filter(({ itemVersion, id, value }) => {
    if (itemVersion !== null) return itemVersion > index.version;
    const row = index.items.find(
      (item) => item.kind === "link" && item.id === id,
    );
    return value
      ? row?.title !== value.url || row.savedAt !== value.savedAt
      : !!row;
  });
  return {
    model: { ...model, pending, load: null, loadError: null, fallback: null },
  };
};

const confirmedWrite = (
  model: Model,
  index: ItemIndex | null,
  write: typeof ConfirmedWrite.Type,
): Update.Return<Model, Message> => {
  const version = model.fallback
    ? model.fallback.itemVersion
    : index?.linksComplete
      ? index.version
      : null;
  const pending = model.pending.filter(({ id }) => id !== write.id);
  // Removing a legacy key does not advance the item cursor.
  if (!hasItem(write.id)) pending.push({ ...write, itemVersion: null });
  else if (isAhead(write.itemVersion, version)) pending.push(write);
  const next = { ...model, pending, request: null };
  // A read already in flight can predate this write, including a legacy
  // write with no item version. Invalidate it before accepting another list.
  return model.load || model.fallback || write.itemVersion === null
    ? loadFallback({ ...next, load: null })
    : { model: next };
};

const notification = (
  key: string,
  variant: Notification["variant"],
  title: string,
) => OutMessage.Notify({ notification: { key, variant, title } });

const writingCreation = (model: Model) => model.request?.kind === "create";

const submitCreation = (
  model: Model,
  context?: Extract<Message, { _tag: "SubmittedToWorkspace" }>,
): Update.Return<Model, Message> => {
  if (!model.creation || model.request) return { model };
  const link = parseLinkInput(model.creation.url);
  const next = {
    ...model,
    creation: {
      ...model.creation,
      validationError: link ? null : invalidUrl,
      saveError: null,
    },
  };
  if (!link) return { model: next };
  const request = crypto.randomUUID();
  return {
    model: { ...next, request: { id: request, kind: "create", linkId: null } },
    commands: [
      Save({
        request,
        accountId: model.accountId,
        ...link,
        ...(context
          ? { destination: context.destination, requestId: context.requestId }
          : {}),
      }),
    ],
  };
};

const toActionMenuMessage = (message: typeof ItemActionMenu.Message.Type) =>
  Message.GotActionMenu({ message });

const requestDeletion = (
  model: Model,
  index: ItemIndex | null,
  id: string,
): Update.Return<Model, Message> => {
  if (model.request || !linksFor(model, index)?.some((link) => link.id === id))
    return { model };
  const request = crypto.randomUUID();
  return {
    model: { ...model, request: { id: request, kind: "delete", linkId: id } },
    commands: [Delete({ request, accountId: model.accountId, id })],
  };
};

const updateActionMenu = (index: ItemIndex | null) =>
  Update.foldChild({
    update: actionMenu.update,
    read: (model: Model) => Option.some(model.actions),
    write: (model, actions) => ({ ...model, actions }),
    toParentMessage: toActionMenuMessage,
    foldOutMessage:
      ({ key, action }): Update.Step<Model, Message> =>
      (model) => {
        const link = linksFor(model, index)?.find(({ id }) => id === key);
        if (!link) return { model };
        if (action === "open")
          return { model, commands: [OpenSavedLink({ id: key })] };
        if (action === "copy")
          return { model, commands: [CopyUrl({ url: link.url })] };
        return requestDeletion(model, index, key);
      },
  });

export const update = (
  model: Model,
  message: Message,
  index: ItemIndex | null = null,
): Update.ReturnWithOutMessage<Model, Message, OutMessage> => {
  // No late completion (including an old 401) can affect a subsequent request/session.
  if ("request" in message && message.request !== model.request?.id)
    return { model };
  if ("load" in message && message.load !== model.load) return { model };
  return Message.match<Update.ReturnWithOutMessage<Model, Message, OutMessage>>(
    message,
    {
      Source: ({ failed }) => receiveSource(model, index, failed),
      Retried: () =>
        model.request || model.load ? { model } : loadFallback(model),
      Filtered: ({ value, restoreFocus }) => ({
        model: { ...model, filter: value, actions: initial.actions },
        ...(restoreFocus ? { commands: [FocusFilter()] } : {}),
      }),
      LoadedFallback: ({ snapshot }) => {
        if (!snapshot)
          return {
            model: {
              ...model,
              load: null,
              loadError: "Could not load links. Try again.",
            },
          };
        const pending = model.pending.filter(
          ({ itemVersion }) =>
            itemVersion !== null &&
            snapshot.itemVersion !== null &&
            itemVersion > snapshot.itemVersion,
        );
        return {
          model: {
            ...model,
            fallback: snapshot,
            pending,
            load: null,
            loadError: null,
          },
        };
      },
      FallbackDenied: () => ({
        model: initial,
        outMessage: OutMessage.SessionExpired(),
      }),
      OpenedCreate: () => ({
        model:
          model.creation || writingCreation(model)
            ? model
            : {
                ...model,
                creation: { url: "", validationError: null, saveError: null },
              },
      }),
      EditedCreateUrl: ({ url }) => ({
        model:
          !model.creation || writingCreation(model)
            ? model
            : {
                ...model,
                creation: { ...model.creation, url, validationError: null },
              },
      }),
      SubmittedCreate: () => submitCreation(model),
      SubmittedToWorkspace: (context) => submitCreation(model, context),
      ClosedCreate: () => ({
        model: writingCreation(model) ? model : { ...model, creation: null },
      }),
      RequestedDeletion: ({ id }) => requestDeletion(model, index, id),
      GotActionMenu: ({ message }) => updateActionMenu(index)(model, message),
      UnmountedLinks: () => ({ model: { ...model, actions: initial.actions } }),
      OpenedSavedLink: () => ({ model }),
      RequestedCopyUrl: ({ url }) => ({ model, commands: [CopyUrl({ url })] }),
      CopiedUrl: ({ copied }) => ({
        model,
        outMessage: copied
          ? OutMessage.Notify({
              notification: {
                key: "links-copy",
                variant: "Success",
                title: "Copied URL.",
                durationMs: 3000,
              },
            })
          : notification(
              "links-copy",
              "Error",
              "Could not copy the URL. Try again.",
            ),
      }),
      FocusedFilter: () => ({ model }),
      RecoveredDeletedLinkFocus: () => ({ model }),
      Saved: ({ link, itemVersion }) =>
        writingCreation(model)
          ? {
              ...confirmedWrite({ ...model, creation: null }, index, {
                id: link.id,
                value: link,
                itemVersion,
              }),
              outMessage: OutMessage.Created(),
            }
          : { model },
      Deleted: ({ id, itemVersion }) => {
        if (model.request?.kind !== "delete" || model.request.linkId !== id)
          return { model };
        const visible = visibleLinks(model.filter, linksFor(model, index));
        const position = visible.findIndex((link) => link.id === id);
        const neighbor = visible[position + 1] ?? visible[position - 1];
        const result = confirmedWrite(
          {
            ...model,
            actions:
              model.actions.row?.key === id ? initial.actions : model.actions,
          },
          index,
          { id, value: null, itemVersion },
        );
        return {
          model: result.model,
          commands: [
            ...(result.commands ?? []),
            ...(position < 0
              ? []
              : [
                  RecoverDeletedLinkFocus({ neighborId: neighbor?.id ?? null }),
                ]),
          ],
          outMessage: OutMessage.DismissNotification({ key: "links-delete" }),
        };
      },
      Failed: ({ error }) => {
        const kind = model.request?.kind;
        const next = { ...model, request: null };
        if (kind === "create" && model.creation)
          return {
            model: {
              ...next,
              creation: { ...model.creation, saveError: error },
            },
          };
        return kind === "delete"
          ? {
              model: next,
              outMessage: notification("links-delete", "Error", error),
            }
          : { model: next };
      },
      SessionExpired: () => ({
        model: initial,
        outMessage: OutMessage.SessionExpired(),
      }),
      CompletedLinkAvatarImageMount: () => ({ model }),
    },
  );
};

export const createView = Submodel.defineView<
  Model,
  Message,
  {
    initialFocus: ReadonlyArray<ChildAttribute>;
    disabled: boolean;
    blocked: boolean;
  }
>((model, { initialFocus, disabled, blocked }, h) => {
  const draft = model.creation;
  if (!draft) return h.empty;
  const saving = writingCreation(model);
  return h.form(
    [h.Class("link-create-form"), h.OnSubmit(Message.SubmittedCreate())],
    [
      field(
        "Link URL",
        input(
          [
            ...initialFocus,
            h.Id(creationUrlId),
            h.Type("text"),
            h.InputMode("url"),
            h.Autocapitalize("off"),
            h.Spellcheck(false),
            h.AriaInvalid(draft.validationError !== null),
            ...(draft.validationError
              ? [h.AriaDescribedBy(creationErrorId)]
              : []),
            h.Placeholder("Paste a URL"),
            h.EnterKeyHint("done"),
            h.Required(true),
            h.Value(draft.url),
            h.Readonly(disabled || saving),
            h.OnInput((url) => Message.EditedCreateUrl({ url })),
          ],
          h,
        ),
        h,
      ),
      ...(draft.validationError
        ? [
            h.p(
              [h.Id(creationErrorId), h.Role("alert")],
              [draft.validationError],
            ),
          ]
        : []),
      alert(
        { message: draft.saveError, severity: "error", announcement: "alert" },
        h,
      ),
      Dialog.footer(
        [
          button(
            {
              variant: "outline",
              disabled: saving,
              onClick: Message.ClosedCreate(),
              children: ["Cancel"],
            },
            h,
          ),
          button(
            {
              type: "submit",
              focusableWhenDisabled: saving,
              disabled:
                disabled ||
                blocked ||
                model.request !== null ||
                !draft.url.trim(),
              children: [saving ? "Saving…" : "Save link"],
            },
            h,
          ),
        ],
        h,
      ),
    ],
  );
});

const savedLinkAvatar = (url: string, h: HtmlBuilder<Message>) => {
  const hostname = websiteIconHostname(url);
  return avatar(
    {
      variant: "square",
      src: hostname ? websiteIconPath(hostname) : null,
      imageMounted: Message.CompletedLinkAvatarImageMount(),
      fallback: h.svg(
        [
          h.ViewBox("0 0 24 24"),
          h.Width("18"),
          h.Height("18"),
          h.Fill("none"),
          h.Stroke("currentColor"),
          h.StrokeWidth("1.75"),
          h.StrokeLinecap("round"),
        ],
        [
          h.path([h.D("M10 13a4 4 0 0 0 6 .4l4-4a4 4 0 0 0-5.7-5.7L12 6")], []),
          h.path(
            [h.D("M14 11a4 4 0 0 0-6-.4l-4 4a4 4 0 0 0 5.7 5.7L12 18")],
            [],
          ),
        ],
      ),
    },
    h,
  );
};

const savedLinkActions = (
  link: SavedLink,
  model: Model,
  deleteDisabled: boolean,
  hasDetails: boolean,
  h: HtmlBuilder<Message>,
) => {
  const items = actions.map((action) => ({
    ...action,
    disabled: action.action === "delete" && deleteDisabled,
  }));
  return h.div(
    [h.Class("saved-link-actions")],
    [
      hasDetails
        ? h.a(
            [
              h.Href(savedLinkPath(link.id)),
              h.AriaLabel(`Details for ${link.url}`),
              h.DataAttribute("slot", "button"),
              h.Class(buttonClassName({ variant: "quiet", size: "sm" })),
            ],
            ["Details"],
          )
        : h.empty,
      actionMenu.view(
        {
          model: model.actions,
          rowKey: link.id,
          label: `Actions for ${link.url}`,
          items,
          toParentMessage: toActionMenuMessage,
        },
        h,
      ),
    ],
  );
};

const savedLinksList = (
  model: Model,
  index: ItemIndex | null,
  disabled: boolean,
  h: HtmlBuilder<Message>,
) => {
  const records = linksFor(model, index);
  const details = new Map(
    index?.items
      .filter((item) => item.kind === "link")
      .map((item) => [item.id, item]),
  );
  const visible = visibleLinks(model.filter, records);
  const hasLinks = !!records?.length;
  const loadError = model.loadError;
  const loading = records === null && loadError === null;
  const emptyTitle =
    records === null || visible.length
      ? null
      : hasLinks
        ? "No links match your filter"
        : "No saved links yet";
  return h.section(
    [h.Class("workspace-list"), h.AriaLabel("Saved links")],
    [
      h.div(
        [h.Class("workspace-results")],
        [
          h.div(
            [h.Class("links-list-content")],
            [
              visuallyHiddenStatus(loading ? "Loading links…" : emptyTitle, h),
              alert(
                {
                  message: loadError,
                  severity: "error",
                  announcement: "status",
                  action: loadError
                    ? button(
                        {
                          variant: "outline",
                          size: "sm",
                          onClick: Message.Retried(),
                          children: ["Retry"],
                        },
                        h,
                      )
                    : undefined,
                },
                h,
              ),
              ...(hasLinks
                ? [
                    h.div(
                      [h.Class("links-filter")],
                      [
                        input(
                          [
                            h.Id(filterId),
                            h.Type("search"),
                            h.AriaLabel("Filter saved links"),
                            h.Placeholder("Filter saved links"),
                            h.Value(model.filter),
                            h.OnInput((value) => Message.Filtered({ value })),
                          ],
                          h,
                        ),
                      ],
                    ),
                  ]
                : []),
              visible.length
                ? collection(
                    {
                      layout: "list",
                      rows: visible,
                      key: (link) => link.id,
                      row: (link) => ({
                        href: link.url,
                        target: "_blank",
                        media: savedLinkAvatar(link.url, h),
                        title: link.url.replace(/^https?:\/\//i, ""),
                        description: savedLinkTime(link.savedAt, h),
                        attributes: ItemActionMenu.rowAttributes(h),
                        linkAttributes: ItemActionMenu.rowLinkAttributes(
                          actionsId,
                          link.id,
                          h,
                        ),
                      }),
                      action: (link) =>
                        savedLinkActions(
                          link,
                          model,
                          disabled || model.request !== null,
                          details.get(link.id)?.title === link.url &&
                            details.get(link.id)?.savedAt === link.savedAt,
                          h,
                        ),
                    },
                    h,
                  )
                : emptyTitle
                  ? empty(
                      {
                        title: emptyTitle,
                        icon: outlineIcon(h, linkIconPaths),
                        ...(hasLinks
                          ? {
                              action: button(
                                {
                                  variant: "outline",
                                  size: "sm",
                                  onClick: Message.Filtered({
                                    value: "",
                                    restoreFocus: true,
                                  }),
                                  children: ["Clear filter"],
                                },
                                h,
                              ),
                            }
                          : {
                              description: "Choose Link from the Create menu.",
                            }),
                      },
                      h,
                    )
                  : loading
                    ? workspaceListSkeleton(h)
                    : h.empty,
            ],
          ),
        ],
      ),
    ],
  );
};

type ViewInputs = ScreenSwitcherInputs & {
  disabled: boolean;
  index: ItemIndex | null;
};

export const view = Submodel.defineView<Model, Message, ViewInputs>(
  (model, { disabled, index, screenSwitcher }, h) =>
    workspace(
      {
        className: "links-workspace",
        layout: "stacked",
        attributes: [h.OnUnmount(Message.UnmountedLinks())],
        header: screenHeader(
          {
            screenSwitcher,
            title: allLinksLabel,
            feedback: [
              h.p(
                [h.Class("workspace-header-progress"), h.Role("status")],
                [model.request?.kind === "delete" ? "Deleting link…" : ""],
              ),
            ],
          },
          h,
        ),
        sidebar: {
          switcher: screenSwitcher,
          content: navigationLinks(
            {
              label: "Links navigation",
              variant: "sidebar",
              destinations: [
                {
                  href: linksPage,
                  label: allLinksLabel,
                  icon: outlineIcon(h, linkIconPaths),
                  current: true,
                },
              ],
            },
            h,
          ),
        },
        list: savedLinksList(model, index, disabled, h),
        hasSelection: false,
      },
      h,
    ),
);
