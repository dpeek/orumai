import { workspacePath } from "@orumai/core";
import {
  alert,
  button,
  empty,
  mailIconPaths,
  navigationLinks,
  outlineIcon,
  spinner,
  taskIconPaths,
  visuallyHiddenStatus,
} from "@orumai/ui";
import { Effect, Schema } from "effect";
import { Command, Submodel, Update } from "foldkit";
import { focus } from "foldkit/dom";
import type { Html, HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import { FileIndex } from "./files-contract.ts";
import {
  homeApi,
  HomeFeed,
  HomeRequestSource,
  HomeSelection,
  HomeSource,
  homeRequestSources,
  projectRecentDocuments,
} from "./home-contract.ts";
import { screenHeader, screenHeaderBack, workspace } from "./workspace.ts";

export const homeIconPaths = [
  "m3 10 9-7 9 7v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z",
  "M9 21v-7h6v7",
] as const;

const recordIconPaths = {
  tasks: taskIconPaths,
  documents: [
    "M6 2h8l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z",
    "M14 2v5h5M8 12h7m-7 4h7",
  ],
  mail: mailIconPaths,
} satisfies Record<HomeSource, readonly string[]>;

const recordPath = ({ source, id }: HomeSelection) =>
  `${workspacePath}#${source}/${id}`;

export const selectionIncluded = (selection: HomeSelection, feed: HomeFeed) =>
  feed[selection.source]?.some(({ id }) => id === selection.id);

export const Model = Schema.Struct({
  feed: HomeFeed,
  // Undefined while the cache is being checked, null after a cache miss.
  filesIndex: Schema.UndefinedOr(Schema.NullOr(FileIndex)),
  request: Schema.NullOr(Schema.String),
  refreshQueued: Schema.Boolean,
});
type Model = typeof Model.Type;

export const initial: Model = {
  feed: {},
  filesIndex: undefined,
  request: null,
  refreshQueued: false,
};

export const Message = defineMessageUnion({
  RefreshRequested: {},
  FilesCacheMissed: {},
  FilesIndexChanged: { index: FileIndex },
  MailAccessChanged: { refresh: Schema.Boolean },
  Retried: { source: HomeSource },
  Loaded: { request: Schema.String, feed: HomeFeed },
  SessionExpired: { request: Schema.String },
  Left: {},
  ReturnedToList: { selection: HomeSelection },
  FocusedList: {},
});
type Message = typeof Message.Type;

const decodeFeed = Schema.decodeUnknownSync(HomeFeed);
const Load = Command.define("LoadHome", {
  args: { request: Schema.String, source: Schema.NullOr(HomeRequestSource) },
  messages: [Message.Loaded, Message.SessionExpired],
  execute: ({ request, source }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(
        source === null ? homeApi : `${homeApi}?source=${source}`,
        { signal, cache: "no-store" },
      );
      if (response.status === 401) return Message.SessionExpired({ request });
      if (!response.ok) throw new Error("Could not load Home");
      return Message.Loaded({
        request,
        feed: decodeFeed(await response.json()),
      });
    }).pipe(
      Effect.orElseSucceed(() =>
        Message.Loaded({
          request,
          feed: Object.fromEntries(
            homeRequestSources(source).map((key) => [key, null]),
          ),
        }),
      ),
    ),
});

const load = (
  model: Model,
  source: HomeSource | null,
): Update.Return<Model, Message> => {
  if (source === null && model.filesIndex === undefined) return { model };
  const request = crypto.randomUUID();
  return {
    model: { ...model, request, refreshQueued: false },
    commands: [
      Load({
        request,
        source: source === null && model.filesIndex ? "tasks-and-mail" : source,
      }),
    ],
  };
};

const withRecentDocuments = (model: Model): Model =>
  model.filesIndex
    ? {
        ...model,
        feed: {
          ...model.feed,
          documents: projectRecentDocuments(model.filesIndex.files, Date.now()),
        },
      }
    : model;

const FocusList = Command.define("FocusHomeList", {
  args: { selection: HomeSelection },
  messages: [Message.FocusedList],
  execute: ({ selection }) =>
    focus(`.home-workspace a[href="${recordPath(selection)}"]`, {
      preventScroll: true,
    }).pipe(
      Effect.catch(() => focus(".home-workspace .workspace-header")),
      Effect.ignore,
      Effect.as(Message.FocusedList()),
    ),
});

export const update = (
  model: Model,
  message: Message,
): Update.Return<Model, Message> =>
  Message.match(message, {
    RefreshRequested: () => {
      const next = withRecentDocuments(model);
      return next.request
        ? { model: { ...next, refreshQueued: true } }
        : load(next, null);
    },
    FilesCacheMissed: () => ({
      model:
        model.filesIndex === undefined ? { ...model, filesIndex: null } : model,
    }),
    FilesIndexChanged: ({ index }) => ({
      model:
        model.filesIndex && index.version <= model.filesIndex.version
          ? model
          : withRecentDocuments({ ...model, filesIndex: index }),
    }),
    MailAccessChanged: ({ refresh }) => {
      const { mail: _, ...feed } = model.feed;
      const next = { ...model, feed };
      // A response already in flight may reflect grants that just changed.
      return refresh ? load(next, null) : { model: next };
    },
    Retried: ({ source }) =>
      model.request || (source === "documents" && model.filesIndex)
        ? { model }
        : load(model, source),
    Loaded: ({ request, feed: response }) => {
      if (model.request !== request) return { model };
      const { documents, ...otherSources } = response;
      const feed = model.filesIndex ? otherSources : response;
      const next = {
        ...model,
        request: null,
        feed: { ...model.feed, ...feed },
      };
      return model.refreshQueued ? load(next, null) : { model: next };
    },
    SessionExpired: () => ({ model }),
    Left: () => ({
      model: {
        ...model,
        filesIndex: model.filesIndex ?? undefined,
        request: null,
        refreshQueued: false,
      },
    }),
    ReturnedToList: ({ selection }) => ({
      model,
      commands: [FocusList({ selection })],
    }),
    FocusedList: () => ({ model }),
  });

const listView = Submodel.defineView<
  Model,
  Message,
  { selection: HomeSelection | null }
>((model, { selection }, h) => {
  const rows = HomeSource.literals
    .flatMap((source) =>
      (model.feed[source] ?? []).map((record) => ({ ...record, source })),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const loading = HomeSource.literals.some(
    (source) => model.feed[source] === undefined,
  );
  const feedback = HomeSource.literals.flatMap((source) =>
    model.feed[source] === null
      ? [
          alert(
            {
              message: `Could not load ${source}.`,
              severity: "error",
              announcement: "status",
              action: button(
                {
                  variant: "outline",
                  size: "sm",
                  onClick: Message.Retried({ source }),
                  ariaLabel: `Retry ${source}`,
                  disabled: model.request !== null,
                  children: ["Retry"],
                },
                h,
              ),
            },
            h,
          ),
        ]
      : [],
  );
  return h.div(
    [h.Class("workspace-list home-list")],
    [
      h.div(
        [h.Class("workspace-results")],
        [
          rows.length
            ? navigationLinks(
                {
                  label: "Recent records",
                  variant: "sidebar",
                  truncateLabels: true,
                  destinations: rows.map((row) => ({
                    href: recordPath(row),
                    label: row.title,
                    icon: outlineIcon(h, recordIconPaths[row.source]),
                    current:
                      selection?.source === row.source &&
                      selection.id === row.id,
                  })),
                },
                h,
              )
            : !loading && feedback.length === 0
              ? empty(
                  {
                    title: "No recent activity",
                    icon: outlineIcon(h, homeIconPaths),
                  },
                  h,
                )
              : h.empty,
          h.div(
            [h.Class("home-source-feedback")],
            [...(loading ? [spinner("Loading Home…", h)] : []), ...feedback],
          ),
          visuallyHiddenStatus(
            !loading && model.request ? "Refreshing Home…" : null,
            h,
          ),
        ],
      ),
    ],
  );
});

export const view = <ParentMessage>(
  model: Model,
  selection: HomeSelection | null,
  detail: Html,
  toParentMessage: (message: Message) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
) =>
  workspace(
    {
      className: "home-workspace",
      layout: "split",
      header: screenHeader(
        {
          title: "Home",
          navigation: selection
            ? [
                h.div(
                  [h.Class("home-back")],
                  [
                    screenHeaderBack(
                      { href: workspacePath, label: "Back to Home list" },
                      h,
                    ),
                  ],
                ),
              ]
            : [],
        },
        h,
      ),
      list: h.submodel({
        slotId: "home-list",
        view: listView,
        model,
        viewInputs: { selection },
        toParentMessage,
      }),
      detail,
      hasSelection: selection !== null,
    },
    h,
  );
