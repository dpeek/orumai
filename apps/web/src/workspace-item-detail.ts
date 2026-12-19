import { matchMessage } from "@orumai/ui/match-message";
import { Html as BrowserHtml } from "effect/ui/html";
import type { View } from "effect/ui";
import { button, combobox, outlineIcon } from "@orumai/ui";
import { Effect, Schema } from "effect";
import * as Command from "./route-command.ts";
import * as Update from "./route-update.ts";
import { UiSchema as MessageSchema } from "effect/ui";
import * as CollectionView from "./collection-view.ts";
import { scopedFileSummary } from "./files-view.ts";
import { workspaceViewPath } from "./saved-views-contract.ts";
import { itemCatalog } from "./items-contract.ts";
import {
  screenHeader,
  screenHeaderBack,
  workspace,
  workspaceRetryButton,
} from "./workspace.ts";
import {
  itemDetailContent,
  itemIcons,
  itemLabel,
  itemLink,
  itemListSection,
  itemPropertyStrip,
} from "./item-detail.ts";
import { readOnlyTaskDescription } from "./task-editor-view.ts";
import { itemHref } from "./item-paths.ts";
import {
  sameWorkspaceItem,
  workspaceItemKey,
} from "./item-reference-contract.ts";
import { readSessionChange } from "./browser-session-change.ts";
import { onScopeRevoked, replicaScope, scopeRevoked } from "./replica-scope.ts";
import { recheckItemAccess, refreshItems } from "./item-replica.ts";
import {
  ItemSource,
  itemCursor,
  itemsAccessHeader,
  itemReadHeaders,
  itemsAccountHeader,
} from "./item-sync-contract.ts";
import {
  ItemSearchResult,
  decodeWorkspaceSearchPage,
  WorkspaceItemDetail,
  WorkspaceItemRef,
  searchApi,
  searchPath,
  workspaceItemApi,
  workspaceItemPath,
  workspaceSearchParams,
} from "./search-contract.ts";

type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const Kind = Schema.Literal("tag");
const Choices = Schema.Array(ItemSearchResult);
export const Model = Schema.Struct({
  item: WorkspaceItemRef,
  accountId: Schema.String,
  source: Schema.optionalKey(ItemSource),
  epoch: Schema.NullOr(Schema.String),
  detail: Schema.NullOr(WorkspaceItemDetail),
  request: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  picker: Schema.NullOr(Kind),
  choices: Schema.NullOr(Choices),
  choiceRequest: Schema.NullOr(Schema.String),
});
type Model = typeof Model.Type;

export const Message = MessageSchema.TaggedEnum({
  Completed: {
    request: Schema.String,
    detail: Schema.NullOr(WorkspaceItemDetail),
    error: Schema.NullOr(Schema.String),
  },
  LoadedChoices: { request: Schema.String, choices: Schema.NullOr(Choices) },
  Retry: {},
  ChangedPicker: { kind: Kind, open: Schema.Boolean },
  Queried: { query: Schema.String },
  Picked: { source: WorkspaceItemRef, target: WorkspaceItemRef },
  Removed: { kind: Kind, source: WorkspaceItemRef, target: WorkspaceItemRef },
});
type Message = typeof Message.Type;
const Edit = Schema.Struct({
  kind: Kind,
  source: WorkspaceItemRef,
  target: WorkspaceItemRef,
  remove: Schema.Boolean,
});

const Load = Command.define("LoadWorkspaceItemDetail", {
  args: {
    request: Schema.String,
    accountId: Schema.String,
    source: Schema.optionalKey(ItemSource),
    epoch: Schema.NullOr(Schema.String),
    item: WorkspaceItemRef,
    edit: Schema.NullOr(Edit),
  },
  messages: [Message.Completed],
  execute: ({ request, accountId, source, epoch, item, edit }) =>
    Effect.tryPromise(async (lifetime) => {
      const scope = source && replicaScope(accountId, source);
      const controller = new AbortController();
      const signal = AbortSignal.any([lifetime, controller.signal]);
      const stop = scope
        ? onScopeRevoked(scope, () => controller.abort())
        : () => {};
      const check = () => {
        signal.throwIfAborted();
        if (epoch !== readSessionChange() || (scope && scopeRevoked(scope)))
          throw new Error("Workspace access changed");
      };
      const headers = {
        ...itemReadHeaders,
        [itemsAccountHeader]: accountId,
        ...(source ? { [itemsAccessHeader]: itemCursor(source, 0) } : {}),
      };
      try {
        check();
        let error: string | null = null;
        if (edit) {
          const path = workspaceItemApi(
            edit.source.workspaceId,
            edit.source.id,
          );
          const result = await fetch(
            `${path}/${edit.kind}/${edit.target.workspaceId}/${edit.target.id}`,
            {
              signal,
              method: edit.remove ? "DELETE" : "PUT",
              headers: { ...headers, "x-effect-auth-csrf": "1" },
            },
          );
          if (result.status === 404)
            recheckItemAccess(accountId, item.workspaceId);
          check();
          if (!result.ok)
            error =
              result.status === 409
                ? "This dependency would create a cycle."
                : "The relationship could not be changed.";
        }
        const response = await fetch(
          workspaceItemApi(item.workspaceId, item.id),
          {
            signal,
            headers,
            cache: "no-store",
          },
        );
        if (response.status === 404) refreshItems(accountId);
        if (!response.ok) throw new Error("Workspace item unavailable");
        const detail = Schema.decodeUnknownSync(WorkspaceItemDetail)(
          await response.json(),
        );
        check();
        if (!sameWorkspaceItem(detail.item, item))
          throw new Error("Workspace item changed");
        return Message.Completed({ request, error, detail });
      } finally {
        stop();
      }
    }).pipe(
      Effect.orElseSucceed(() =>
        Message.Completed({
          request,
          detail: null,
          error: "This workspace item is unavailable.",
        }),
      ),
    ),
});

const Find = Command.define("FindWorkspaceItemRelationships", {
  args: {
    request: Schema.String,
    accountId: Schema.String,
    item: WorkspaceItemRef,
    source: ItemSource,
    query: Schema.String,
  },
  messages: [Message.LoadedChoices],
  execute: ({ request, accountId, item, query, source }) =>
    Effect.tryPromise(async (signal) => {
      const params = workspaceSearchParams({
        query,
        tagIds: [],
        workspaceIds: [item.workspaceId],
        type: "tag-choices",
        sort: "title",
      });
      const response = await fetch(`${searchApi}?${params}`, {
        signal,
        cache: "no-store",
        headers: {
          ...itemReadHeaders,
          [itemsAccountHeader]: accountId,
          [itemsAccessHeader]: itemCursor(source, 0),
        },
      });
      if (!response.ok) throw new Error("Choices unavailable");
      const page = decodeWorkspaceSearchPage(await response.json());
      return Message.LoadedChoices({
        request,
        choices:
          page.unavailable || page.indexIncomplete
            ? null
            : page.results.filter(
                (row): row is ItemSearchResult =>
                  row.kind !== "mail" &&
                  row.workspaceId === item.workspaceId &&
                  row.id !== item.id,
              ),
      });
    }).pipe(
      Effect.orElseSucceed(() =>
        Message.LoadedChoices({ request, choices: null }),
      ),
    ),
});

const load = (
  model: Model,
  edit: typeof Edit.Type | null = null,
): Update.Return<Model, Message> => {
  const request = crypto.randomUUID();
  return {
    model: { ...model, request, error: null },
    commands: [
      Load({
        request,
        accountId: model.accountId,
        item: model.item,
        epoch: model.epoch,
        ...(model.source ? { source: model.source } : {}),
        edit,
      }),
    ],
  };
};

export const waiting = (
  accountId: string,
  item: WorkspaceItemRef,
  source?: ItemSource,
) => ({
  accountId,
  epoch: readSessionChange(),
  ...(source ? { source } : {}),
  item,
  detail: null,
  request: null,
  error: null,
  picker: null,
  choices: null,
  choiceRequest: null,
});

export const open = (
  accountId: string,
  item: WorkspaceItemRef,
  source: ItemSource,
) => load(waiting(accountId, item, source));

export const refresh = (model: Model) => load(model);

export const unavailable = (model: Model): Model => ({
  ...model,
  detail: null,
  request: null,
  picker: null,
  choices: null,
  choiceRequest: null,
  error: "You no longer have access to this workspace item.",
});

export const checkingAccess = (model: Model): Model => ({
  ...unavailable(model),
  error: "Checking workspace access…",
});

const tagEditorSource = ({ detail, source }: Model) =>
  detail?.canEdit && !detail.initial && itemCatalog[detail.item.kind].taggable
    ? source
    : undefined;

const find = (model: Model, kind: typeof Kind.Type, query: string) => {
  const source = tagEditorSource(model);
  if (!source) return { model };
  const request = crypto.randomUUID();
  return {
    model: { ...model, picker: kind, choices: null, choiceRequest: request },
    commands: [
      Find({
        request,
        accountId: model.accountId,
        item: model.item,
        source,
        query,
      }),
    ],
  };
};

export const update = (
  model: Model,
  message: Message,
): Update.Return<Model, Message> =>
  model.epoch !== readSessionChange() ||
  (model.source && scopeRevoked(replicaScope(model.accountId, model.source)))
    ? { model: unavailable(model) }
    : matchMessage<Update.Return<Model, Message>>()(message, {
        Completed: ({ request, detail, error }) =>
          request === model.request
            ? { model: { ...model, detail, error, request: null } }
            : { model },
        LoadedChoices: ({ request, choices }) =>
          request === model.choiceRequest
            ? { model: { ...model, choices, choiceRequest: null } }
            : { model },
        Retry: () => {
          if (
            model.source &&
            model.error === "This workspace item is unavailable."
          )
            return load(model);
          recheckItemAccess(model.accountId, model.item.workspaceId);
          return { model };
        },
        ChangedPicker: ({ kind, open }) =>
          open
            ? find(model, kind, "")
            : model.picker === kind
              ? { model: { ...model, picker: null, choiceRequest: null } }
              : { model },
        Queried: ({ query }) =>
          model.picker ? find(model, model.picker, query) : { model },
        Picked: ({ source, target }) =>
          tagEditorSource(model) &&
          model.picker &&
          !model.request &&
          sameWorkspaceItem(source, model.item) &&
          target.workspaceId === source.workspaceId &&
          model.choices?.some(
            (choice) =>
              choice.workspaceId === target.workspaceId &&
              choice.id === target.id,
          )
            ? load(
                { ...model, picker: null, choiceRequest: null },
                { kind: model.picker, source, target, remove: false },
              )
            : { model },
        Removed: (edit) => {
          if (
            model.request ||
            !tagEditorSource(model) ||
            edit.source.workspaceId !== model.item.workspaceId ||
            edit.target.workspaceId !== model.item.workspaceId
          )
            return { model };
          const confirmed =
            sameWorkspaceItem(edit.source, model.item) &&
            model.detail?.tags?.some(({ id }) => id === edit.target.id);
          return confirmed ? load(model, { ...edit, remove: true }) : { model };
        },
      });

const itemTitle = (model: Model) =>
  model.detail?.item.title ?? "Workspace item";

const projectFiles = <ParentMessage>(
  rows: WorkspaceItemDetail["related"],
  href: (item: WorkspaceItemRef) => string,
  h: HtmlBuilder<ParentMessage>,
) => {
  const files = rows.filter(({ kind }) => kind === "file");
  return files.length
    ? itemListSection(
        {
          title: "Files",
          count: files.length,
          rows: files,
          key: workspaceItemKey,
          href,
        },
        h,
      )
    : null;
};

const itemContent = <ParentMessage>(
  model: Model,
  showWorkspace: boolean,
  toParent: (message: Message) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
  dependencies?: Html,
  relatedHref: (item: WorkspaceItemRef) => string = ({ workspaceId, id }) =>
    workspaceItemPath(workspaceId, id),
) => {
  const { detail } = model;
  const editable = Boolean(tagEditorSource(model));
  const projectTasks = CollectionView.workspaceProjectTasks(model.item);

  const tagsSection = (rows: NonNullable<WorkspaceItemDetail["tags"]>) => {
    const kind = "tag";
    const existing = new Set(rows.map(({ id }) => id));
    return h.section.children([
      h.h2.children(["Tags"]),
      h.ul.children(
        rows.map(({ id, name }) => {
          const target = { workspaceId: model.item.workspaceId, id };
          const link = itemLink({ kind, title: name }, relatedHref(target), h);
          return h.li.key(workspaceItemKey(target)).children([
            h.a
              .class("workspace-item-label")
              .attr("aria-description", itemLabel(kind))
              .attr("href", link.href)
              .children([link.media, link.title]),
            editable
              ? button(
                  {
                    variant: "ghost",
                    size: "sm",
                    children: [`Remove ${name}`],
                    disabled: Boolean(model.request),
                    onClick: toParent(
                      Message.Removed({ kind, source: model.item, target }),
                    ),
                  },
                  h,
                )
              : null,
          ]);
        }),
      ),
      !editable
        ? null
        : combobox(
            {
              id: `workspace-item-${kind}`,
              label: "Add tags",
              triggerLabel: "Add tags",
              triggerText: "Add tags",
              triggerIconPaths: [],
              searchLabel: "Find an item in this workspace",
              open: model.picker === kind,
              selected: [],
              disabled: Boolean(model.request),
              emptyMessage: model.choiceRequest
                ? "Loading…"
                : "No matching items.",
              feedback:
                model.picker === kind && !model.choiceRequest && !model.choices
                  ? "Choices are unavailable."
                  : null,
              items:
                model.picker === kind
                  ? (model.choices ?? [])
                      .filter(({ id }) => !existing.has(id))
                      .map(({ id, title }) => ({ value: id, label: title }))
                  : [],
              onOpenChange: (open) =>
                toParent(Message.ChangedPicker({ kind, open })),
              onQuery: (query) => toParent(Message.Queried({ query })),
              onPick: (id) =>
                toParent(
                  Message.Picked({
                    source: model.item,
                    target: { workspaceId: model.item.workspaceId, id },
                  }),
                ),
            },
            h,
          ),
    ]);
  };
  return [
    model.error ? h.p.attr("role", "alert").children([model.error]) : null,
    !detail
      ? model.request
        ? h.p.attr("role", "status").children(["Loading workspace item…"])
        : workspaceRetryButton(toParent(Message.Retry()), h)
      : h.div.children([
          detail.item.kind === "file"
            ? scopedFileSummary(detail, showWorkspace, h)
            : h.p
                .class("workspace-item-label")
                .attr("title", itemLabel(detail.item.kind))
                .children([
                  outlineIcon(h, itemIcons[detail.item.kind]),
                  ...(showWorkspace || !detail.initial
                    ? [detail.item.workspaceName]
                    : []),
                ]),
          ...(detail.item.kind === "task" && dependencies
            ? [itemPropertyStrip([dependencies], h)]
            : []),
          detail.item.kind !== "file" && detail.description
            ? detail.item.kind === "task"
              ? readOnlyTaskDescription(detail.item.id, detail.description, h)
              : h.p.children([detail.description])
            : null,
          detail.item.kind === "project"
            ? h.p.children([
                h.a.attr("href", projectTasks).children(["View project tasks"]),
              ])
            : null,
          (detail.initial && detail.item.kind !== "file") ||
          detail.item.kind === "view"
            ? h.p.children([
                h.a
                  .attr(
                    "href",
                    detail.item.kind === "view"
                      ? workspaceViewPath(
                          detail.item.workspaceId,
                          detail.item.id,
                        )
                      : itemHref(detail.item),
                  )
                  .children(["Open item"]),
              ])
            : null,
          detail.url && /^https?:\/\//iu.test(detail.url)
            ? h.a.attr("href", detail.url).children([detail.url])
            : null,
          ...(itemCatalog[detail.item.kind].taggable &&
          (editable || detail.tags?.length)
            ? [tagsSection(detail.tags ?? [])]
            : []),
          detail.item.kind === "project"
            ? projectFiles(detail.related, relatedHref, h)
            : null,
        ]),
  ];
};

export const pane = <ParentMessage>(
  model: Model,
  showWorkspace: boolean,
  toParent: (message: Message) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
  dependencies?: Html,
  relatedHref?: (item: WorkspaceItemRef) => string,
) => ({
  title: itemTitle(model),
  detail: h.section
    .key(workspaceItemKey(model.item))
    .class("workspace-detail item-detail")
    .attr(
      "aria-label",
      model.detail
        ? `${itemLabel(model.detail.item.kind)} details`
        : "Workspace item details",
    )
    .attr("tabindex", String(-1))
    .children([
      itemDetailContent(
        itemContent(
          model,
          showWorkspace,
          toParent,
          h,
          dependencies,
          relatedHref,
        ),
        h,
      ),
    ]),
});

export const view = <ParentMessage>(
  model: Model,
  returnTo: string | null,
  showWorkspace: boolean,
  toParent: (message: Message) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
  dependencies?: Html,
) => {
  const back = screenHeaderBack(
    {
      href: returnTo ?? searchPath,
      label: returnTo ? "Back to results" : "Back to Search",
    },
    h,
  );
  return workspace(
    {
      className: "search-workspace",
      layout: "stacked",
      hasSelection: false,
      header: screenHeader(
        {
          title: itemTitle(model),
          navigation: [back],
        },
        h,
      ),
      list: h.div
        .class("workspace-list")
        .children([
          itemDetailContent(
            itemContent(model, showWorkspace, toParent, h, dependencies),
            h,
            { scrollable: true },
          ),
        ]),
    },
    h,
  );
};
