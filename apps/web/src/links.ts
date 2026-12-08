import { Link, LinkList } from "@orumai/core/links";
import {
  alert,
  avatar,
  button,
  Dialog,
  empty,
  field,
  input,
  item,
  ItemActionMenu,
  itemGroup,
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
import {
  deleteLink,
  linksPage,
  parseLinkInput,
  saveLink,
} from "./links-client.ts";
import {
  LinkChange,
  LinksSnapshot,
  applyLinkChanges,
  orderSavedLinks,
} from "./links-sync-contract.ts";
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
const actions = [
  {
    action: "open",
    label: "Open",
    icon: (h: HtmlBuilder<Message>) =>
      outlineIcon(h, [
        "M13 5h6v6m0-6-9 9m7-1v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h5",
      ]),
  },
  {
    action: "copy",
    label: "Copy URL",
    icon: (h: HtmlBuilder<Message>) =>
      outlineIcon(h, ["M9 9h10v10H9zM15 9V5H5v10h4"]),
  },
  {
    action: "delete",
    label: "Delete",
    icon: (h: HtmlBuilder<Message>) => outlineIcon(h, trashIconPaths),
    destructive: true,
  },
] as const;
const actionMenu = ItemActionMenu.create<(typeof actions)[number]["action"]>();
export const Model = Schema.Struct({
  accountId: Schema.String,
  replica: Schema.NullOr(Schema.String),
  sequence: Schema.NullOr(Schema.Int),
  httpChanges: Schema.Array(LinkChange),
  filter: Schema.String,
  records: Schema.NullOr(LinkList),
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
  replica: null,
  sequence: null,
  httpChanges: [],
  filter: "",
  records: null,
  actions: ItemActionMenu.init(actionsId),
  creation: null,
  request: null,
  loadError: null,
};
export const Message = defineMessageUnion({
  Requested: {},
  Retried: {},
  Filtered: {
    value: Schema.String,
    restoreFocus: Schema.optional(Schema.Boolean),
  },
  ReplicaChanged: { replica: Schema.String, snapshot: LinksSnapshot },
  ReplicaUnavailable: { replica: Schema.String },
  ReplicaDenied: { replica: Schema.String },
  OpenedCreate: {},
  EditedCreateUrl: { url: Schema.String },
  SubmittedCreate: {},
  ClosedCreate: {},
  RequestedDeletion: { id: Schema.String },
  GotActionMenu: { message: ItemActionMenu.Message },
  UnmountedLinks: {},
  OpenedSavedLink: {},
  CopiedUrl: { copied: Schema.Boolean },
  FocusedFilter: {},
  RecoveredDeletedLinkFocus: {},
  Saved: { request: Schema.String, link: Link, sequence: Schema.Int },
  Deleted: { request: Schema.String, id: Schema.String, sequence: Schema.Int },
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

const Save = Command.define("StoreLink", {
  args: {
    request: Schema.String,
    accountId: Schema.String,
    url: Schema.String,
  },
  messages: [Message.Saved, Message.SessionExpired, Message.Failed],
  execute: ({ request, accountId, url }) =>
    saveLink(accountId, url).pipe(
      Effect.map((result) =>
        result === null
          ? Message.SessionExpired({ request })
          : Message.Saved({ request, ...result }),
      ),
      Effect.catch(() =>
        Effect.succeed(
          Message.Failed({
            request,
            error: "Could not confirm the save. Reload to check your links.",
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
      Effect.map((sequence) =>
        sequence === null
          ? Message.SessionExpired({ request })
          : Message.Deleted({ request, id, sequence }),
      ),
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
const startReplica = (model: Model): Model => ({
  ...model,
  replica: crypto.randomUUID(),
  loadError: null,
});

const visibleLinks = (model: Model) => {
  const search = model.filter.trim().toLowerCase();
  return (
    model.records?.filter(({ url }) => url.toLowerCase().includes(search)) ?? []
  );
};

const applyHttpChange = (model: Model, change: LinkChange): Model => {
  if (model.sequence !== null && change.sequence <= model.sequence)
    return model;
  const id = change._tag === "Upsert" ? change.link.id : change.id;
  const httpChanges = [
    ...model.httpChanges.filter(
      (pending) =>
        (pending._tag === "Upsert" ? pending.link.id : pending.id) !== id,
    ),
    change,
  ];
  const remaining = model.records?.filter((link) => link.id !== id) ?? [];
  return {
    ...model,
    httpChanges,
    records:
      change._tag === "Upsert"
        ? model.records !== null || model.replica !== null
          ? orderSavedLinks([...remaining, change.link])
          : null
        : model.records && remaining,
  };
};

const notification = (
  key: string,
  variant: Notification["variant"],
  title: string,
) => OutMessage.Notify({ notification: { key, variant, title } });

const writingCreation = (model: Model) => model.request?.kind === "create";

const submitCreation = (model: Model): Update.Return<Model, Message> => {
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
    commands: [Save({ request, accountId: model.accountId, ...link })],
  };
};

const toActionMenuMessage = (message: typeof ItemActionMenu.Message.Type) =>
  Message.GotActionMenu({ message });

const requestDeletion = (
  model: Model,
  id: string,
): Update.Return<Model, Message> => {
  if (model.request || !model.records?.some((link) => link.id === id))
    return { model };
  const request = crypto.randomUUID();
  return {
    model: { ...model, request: { id: request, kind: "delete", linkId: id } },
    commands: [Delete({ request, accountId: model.accountId, id })],
  };
};

const updateActionMenu = Update.foldChild({
  update: actionMenu.update,
  read: (model: Model) => Option.some(model.actions),
  write: (model, actions) => ({ ...model, actions }),
  toParentMessage: toActionMenuMessage,
  foldOutMessage:
    ({ key, action }): Update.Step<Model, Message> =>
    (model) => {
      const link = model.records?.find(({ id }) => id === key);
      if (!link) return { model };
      if (action === "open")
        return { model, commands: [OpenSavedLink({ id: key })] };
      if (action === "copy")
        return { model, commands: [CopyUrl({ url: link.url })] };
      return requestDeletion(model, key);
    },
});

export const update = (
  model: Model,
  message: Message,
): Update.ReturnWithOutMessage<Model, Message, OutMessage> => {
  // No late completion (including an old 401) can affect a subsequent request/session.
  if ("request" in message && message.request !== model.request?.id)
    return { model };
  if ("replica" in message && message.replica !== model.replica)
    return { model };
  return Message.match<Update.ReturnWithOutMessage<Model, Message, OutMessage>>(
    message,
    {
      Requested: () => ({
        model: model.replica === null ? startReplica(model) : model,
      }),
      Retried: () => ({ model: model.request ? model : startReplica(model) }),
      Filtered: ({ value, restoreFocus }) => ({
        model: { ...model, filter: value, actions: initial.actions },
        ...(restoreFocus ? { commands: [FocusFilter()] } : {}),
      }),
      ReplicaChanged: ({ snapshot }) => {
        if (model.sequence !== null && snapshot.sequence <= model.sequence)
          return { model };
        const httpChanges = model.httpChanges.filter(
          ({ sequence }) => sequence > snapshot.sequence,
        );
        return {
          model: {
            ...model,
            sequence: snapshot.sequence,
            records: applyLinkChanges(snapshot, httpChanges).links,
            httpChanges,
            loadError: null,
          },
        };
      },
      ReplicaUnavailable: () => ({
        model:
          model.records === null
            ? { ...model, loadError: "Could not load links. Try again." }
            : model,
      }),
      ReplicaDenied: () => ({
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
      ClosedCreate: () => ({
        model: writingCreation(model) ? model : { ...model, creation: null },
      }),
      RequestedDeletion: ({ id }) => requestDeletion(model, id),
      GotActionMenu: ({ message }) => updateActionMenu(model, message),
      UnmountedLinks: () => ({ model: { ...model, actions: initial.actions } }),
      OpenedSavedLink: () => ({ model }),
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
      Saved: ({ link, sequence }) =>
        writingCreation(model)
          ? {
              model: {
                ...applyHttpChange(
                  model,
                  LinkChange.cases.Upsert.make({ link, sequence }),
                ),
                creation: null,
                request: null,
              },
              outMessage: OutMessage.Created(),
            }
          : { model },
      Deleted: ({ id, sequence }) => {
        if (model.request?.kind !== "delete" || model.request.linkId !== id)
          return { model };
        const visible = visibleLinks(model);
        const index = visible.findIndex((link) => link.id === id);
        const neighbor = visible[index + 1] ?? visible[index - 1];
        return {
          model: {
            ...applyHttpChange(
              model,
              LinkChange.cases.Remove.make({ id, sequence }),
            ),
            request: null,
            actions:
              model.actions.row?.key === id ? initial.actions : model.actions,
          },
          commands:
            index < 0
              ? []
              : [
                  RecoverDeletedLinkFocus({
                    neighborId: neighbor?.id ?? null,
                  }),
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
  { initialFocus: ReadonlyArray<ChildAttribute>; disabled: boolean }
>((model, { initialFocus, disabled }, h) => {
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
              disabled: disabled || model.request !== null || !draft.url.trim(),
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

const savedLinkRow = (
  link: typeof Link.Type,
  model: Model,
  deleteDisabled: boolean,
  h: HtmlBuilder<Message>,
) => {
  const items = actions.map(({ icon, ...action }) => ({
    ...action,
    icon: icon(h),
    disabled: action.action === "delete" && deleteDisabled,
  }));
  return item(
    {
      key: link.id,
      href: link.url,
      target: "_blank",
      media: savedLinkAvatar(link.url, h),
      title: link.url.replace(/^https?:\/\//i, ""),
      description: h.time(
        [h.Datetime(new Date(link.savedAt).toISOString())],
        [savedAtFormat.format(link.savedAt)],
      ),
      attributes: ItemActionMenu.rowAttributes(link.id, toActionMenuMessage, h),
      linkAttributes: ItemActionMenu.rowLinkAttributes(
        actionsId,
        link.id,
        items,
        toActionMenuMessage,
        h,
      ),
      action: actionMenu.view(
        {
          model: model.actions,
          rowKey: link.id,
          label: `Actions for ${link.url}`,
          items,
          toParentMessage: toActionMenuMessage,
        },
        h,
      ),
    },
    h,
  );
};

const savedLinksList = (
  model: Model,
  disabled: boolean,
  h: HtmlBuilder<Message>,
) => {
  const visible = visibleLinks(model);
  const hasLinks = !!model.records?.length;
  const loadError = model.records === null ? model.loadError : null;
  const loading = model.records === null && loadError === null;
  const emptyTitle =
    model.records === null || visible.length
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
                ? itemGroup(
                    visible.map((link) =>
                      savedLinkRow(
                        link,
                        model,
                        disabled || model.request !== null,
                        h,
                      ),
                    ),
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

type ViewInputs = ScreenSwitcherInputs & { disabled: boolean };

export const view = Submodel.defineView<Model, Message, ViewInputs>(
  (model, { disabled, screenSwitcher }, h) =>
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
        list: savedLinksList(model, disabled, h),
        hasSelection: false,
      },
      h,
    ),
);
