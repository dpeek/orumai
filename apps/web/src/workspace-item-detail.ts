import { button, combobox, outlineIcon } from "@orumai/ui";
import { Effect, Schema } from "effect";
import { Command, Update } from "foldkit";
import type { Html, HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import * as CollectionView from "./collection-view.ts";
import { workspaceViewPath } from "./saved-views-contract.ts";
import { itemCatalog } from "./items-contract.ts";
import { screenHeader, screenHeaderBack, workspace } from "./workspace.ts";
import { itemIcons, itemLabels, itemLink } from "./item-detail.ts";
import { queryItems } from "./item-query.ts";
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
  SearchWorkspace,
  searchApi,
  searchPath,
  workspaceFileContentApi,
  workspaceItemApi,
  workspaceItemPath,
  workspaceSearchParams,
} from "./search-contract.ts";

const Kind = Schema.Literals(["related", "dependency", "tag"]);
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

export const Message = defineMessageUnion({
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
const sameItem = Schema.toEquivalence(WorkspaceItemRef);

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
        if (
          detail.item.workspaceId !== item.workspaceId ||
          detail.item.id !== item.id
        )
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
    workspace: SearchWorkspace,
    kind: Kind,
    query: Schema.String,
  },
  messages: [Message.LoadedChoices],
  execute: ({ request, accountId, item, kind, query, source, workspace }) =>
    Effect.tryPromise(async (signal) => {
      if (kind === "related") {
        const choices = await queryItems({
          accountId,
          workspace,
          access: source,
          sourceId: item.id,
          query,
          index: null,
          excludeIds: [],
          signal,
        });
        return Message.LoadedChoices({ request, choices });
      }
      const params = workspaceSearchParams({
        query,
        tagIds: [],
        workspaceIds: [item.workspaceId],
        type: kind === "tag" ? "tag-choices" : "tasks",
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

const find = (model: Model, kind: typeof Kind.Type, query: string) => {
  if (
    !model.detail?.canEdit ||
    !model.source ||
    (kind === "tag" && model.detail.initial)
  )
    return { model };
  const request = crypto.randomUUID();
  return {
    model: { ...model, picker: kind, choices: null, choiceRequest: request },
    commands: [
      Find({
        request,
        accountId: model.accountId,
        item: model.item,
        source: model.source,
        workspace: {
          id: model.detail.item.workspaceId,
          name: model.detail.item.workspaceName,
          initial: model.detail.initial,
        },
        kind,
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
    : Message.match<Update.Return<Model, Message>>(message, {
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
          model.source &&
          model.detail?.canEdit &&
          model.picker &&
          !model.request &&
          sameItem(source, model.item) &&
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
            !model.source ||
            !model.detail?.canEdit ||
            edit.source.workspaceId !== model.item.workspaceId ||
            edit.target.workspaceId !== model.item.workspaceId
          )
            return { model };
          const source = sameItem(edit.source, model.item);
          const target = sameItem(edit.target, model.item);
          const confirmed =
            edit.kind === "tag"
              ? source &&
                model.detail.tags?.some(({ id }) => id === edit.target.id)
              : edit.kind === "related"
                ? source &&
                  model.detail.related.some(({ id }) => id === edit.target.id)
                : (source &&
                    model.detail.dependsOn.some(
                      ({ id }) => id === edit.target.id,
                    )) ||
                  (target &&
                    model.detail.blocks.some(
                      ({ id }) => id === edit.source.id,
                    ));
          return confirmed ? load(model, { ...edit, remove: true }) : { model };
        },
      });

const itemTitle = (model: Model) =>
  model.detail?.item.title ?? "Workspace item";

const itemContent = <ParentMessage>(
  model: Model,
  showWorkspace: boolean,
  toParent: (message: Message) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
  onCreatePrerequisite?: ParentMessage,
  relatedHref: (item: WorkspaceItemRef) => string = ({ workspaceId, id }) =>
    workspaceItemPath(workspaceId, id),
) => {
  const { detail } = model;
  const canEdit = Boolean(model.source && detail?.canEdit);
  const projectTasks = CollectionView.workspaceProjectTasks(model.item);

  const section = (
    title: string,
    kind: typeof Kind.Type,
    rows: readonly ItemSearchResult[],
    incoming = false,
  ) => {
    const existing = new Set(rows.map(({ id }) => id));
    const editable =
      canEdit &&
      (detail?.item.kind !== "contact" || kind === "related") &&
      !(kind === "tag" && detail?.initial);
    return h.section(
      [],
      [
        h.h2([], [title]),
        kind === "dependency" && !incoming && editable && onCreatePrerequisite
          ? button(
              {
                variant: "outline",
                size: "sm",
                onClick: onCreatePrerequisite,
                children: ["New prerequisite"],
              },
              h,
            )
          : h.empty,
        h.ul(
          [],
          rows.flatMap((row) =>
            row.workspaceId
              ? [
                  h.li(
                    [h.Key(`${row.workspaceId}/${row.id}`)],
                    [
                      h.a(
                        [
                          h.Class("workspace-item-label"),
                          h.AriaDescription(itemLabels[row.kind]),
                          h.Href(
                            relatedHref({
                              workspaceId: row.workspaceId,
                              id: row.id,
                            }),
                          ),
                        ],
                        [outlineIcon(h, itemIcons[row.kind]), row.title],
                      ),
                      editable
                        ? button(
                            {
                              variant: "ghost",
                              size: "sm",
                              children: [`Remove ${row.title}`],
                              disabled: Boolean(model.request),
                              onClick: toParent(
                                Message.Removed({
                                  kind,
                                  source: incoming
                                    ? {
                                        workspaceId: row.workspaceId,
                                        id: row.id,
                                      }
                                    : model.item,
                                  target: incoming
                                    ? model.item
                                    : {
                                        workspaceId: row.workspaceId,
                                        id: row.id,
                                      },
                                }),
                              ),
                            },
                            h,
                          )
                        : h.empty,
                    ],
                  ),
                ]
              : [],
          ),
        ),
        incoming || !editable
          ? h.empty
          : combobox(
              {
                id: `workspace-item-${kind}`,
                label: `Add ${title.toLowerCase()}`,
                triggerLabel: `Add ${title.toLowerCase()}`,
                triggerText: `Add ${title.toLowerCase()}`,
                triggerIconPaths: [],
                searchLabel: "Find an item in this workspace",
                open: model.picker === kind,
                selected: [],
                disabled: Boolean(model.request),
                emptyMessage: model.choiceRequest
                  ? "Loading…"
                  : "No matching items.",
                feedback:
                  model.picker === kind &&
                  !model.choiceRequest &&
                  !model.choices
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
      ],
    );
  };
  return [
    model.error ? h.p([h.Role("alert")], [model.error]) : h.empty,
    !detail
      ? model.request
        ? h.p([h.Role("status")], ["Loading workspace item…"])
        : button(
            {
              variant: "outline",
              size: "sm",
              children: ["Try again"],
              onClick: toParent(Message.Retry()),
            },
            h,
          )
      : h.div(
          [],
          [
            h.p(
              [
                h.Class("workspace-item-label"),
                h.Title(itemLabels[detail.item.kind]),
              ],
              [
                outlineIcon(h, itemIcons[detail.item.kind]),
                ...(showWorkspace || !detail.initial
                  ? [detail.item.workspaceName]
                  : []),
              ],
            ),
            detail.description ? h.p([], [detail.description]) : h.empty,
            detail.item.kind === "project"
              ? h.p([], [h.a([h.Href(projectTasks)], ["View project tasks"])])
              : h.empty,
            detail.initial || detail.item.kind === "view"
              ? h.p(
                  [],
                  [
                    h.a(
                      [
                        h.Href(
                          detail.item.kind === "view"
                            ? workspaceViewPath(
                                detail.item.workspaceId,
                                detail.item.id,
                              )
                            : itemLink(detail.item, h).href,
                        ),
                      ],
                      ["Open item"],
                    ),
                  ],
                )
              : h.empty,
            !detail.initial && detail.downloadable
              ? h.p(
                  [],
                  [
                    h.a(
                      [
                        h.Href(
                          workspaceFileContentApi(
                            model.item.workspaceId,
                            model.item.id,
                          ),
                        ),
                        h.Attribute("download", ""),
                      ],
                      ["Download file"],
                    ),
                  ],
                )
              : h.empty,
            detail.url && /^https?:\/\//iu.test(detail.url)
              ? h.a([h.Href(detail.url)], [detail.url])
              : h.empty,
            ...(itemCatalog[detail.item.kind].taggable &&
            ((canEdit && !detail.initial) || detail.tags?.length)
              ? [
                  section(
                    "Tags",
                    "tag",
                    (detail.tags ?? []).map(({ id, name }) => ({
                      id,
                      title: name,
                      kind: "tag",
                      timestamp: 0,
                      workspaceId: detail.item.workspaceId,
                    })),
                  ),
                ]
              : []),
            section("Related items", "related", detail.related),
            ...(detail.item.kind === "task"
              ? [
                  section("Prerequisite tasks", "dependency", detail.dependsOn),
                  section("Dependent tasks", "dependency", detail.blocks, true),
                ]
              : []),
          ],
        ),
  ];
};

export const pane = <ParentMessage>(
  model: Model,
  showWorkspace: boolean,
  toParent: (message: Message) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
  onCreatePrerequisite?: ParentMessage,
  relatedHref?: (item: WorkspaceItemRef) => string,
  privateRelated?: Html,
) => ({
  title: itemTitle(model),
  detail: h.section(
    [
      h.Key(`${model.item.workspaceId}/${model.item.id}`),
      h.Class("workspace-detail item-detail"),
      h.AriaLabel(
        model.detail
          ? `${itemLabels[model.detail.item.kind]} details`
          : "Workspace item details",
      ),
      h.Tabindex(-1),
    ],
    [
      h.div(
        [h.Class("item-detail-content")],
        [
          ...itemContent(
            model,
            showWorkspace,
            toParent,
            h,
            onCreatePrerequisite,
            relatedHref,
          ),
          ...(privateRelated ? [privateRelated] : []),
        ],
      ),
    ],
  ),
});

export const view = <ParentMessage>(
  model: Model,
  returnTo: string | null,
  showWorkspace: boolean,
  toParent: (message: Message) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
  onCreatePrerequisite?: ParentMessage,
  privateRelated?: Html,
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
      list: h.div(
        [h.Class("workspace-list")],
        [
          h.div(
            [h.Class("workspace-results item-detail-content")],
            [
              ...itemContent(
                model,
                showWorkspace,
                toParent,
                h,
                onCreatePrerequisite,
              ),
              ...(privateRelated ? [privateRelated] : []),
            ],
          ),
        ],
      ),
    },
    h,
  );
};
