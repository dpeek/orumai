import { workspacePath } from "@orumai/core";
import {
  alert,
  button,
  collection,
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
import { settingsSectionPath } from "./settings-route.ts";
import { includesWorkspace } from "./active-workspaces.ts";
import { FileIndex } from "./files-contract.ts";
import {
  homeApi,
  HomeFeed,
  homeItemLimit,
  HomeRequestSource,
  HomeSelection,
  HomeSource,
  homeRequestSources,
  projectActiveTasks,
  projectRecentDocuments,
} from "./home-contract.ts";
import { filesFromItems } from "./item-files.ts";
import { tasksFromItems } from "./item-tasks.ts";
import {
  type ItemSource,
  type WorkspaceItemSync,
} from "./item-sync-contract.ts";
import { workspaceItemPath } from "./search-contract.ts";
import { readableSource, sourceSnapshot } from "./workspace-search-sources.ts";
import { compareBinary } from "./replica-records.ts";
import { TaskSnapshot } from "./tasks-contract.ts";
import {
  screenHeader,
  screenHeaderBack,
  workspace,
  workspaceSourceLabel,
} from "./workspace.ts";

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

export const recordPath = ({
  source,
  id,
  workspaceId,
  initial,
}: HomeSelection & { workspaceId?: string; initial?: boolean }) =>
  workspaceId && !initial
    ? workspaceItemPath(workspaceId, id)
    : `${workspacePath}#${source}/${id}`;

export const selectionIncluded = (selection: HomeSelection, feed: HomeFeed) =>
  feed[selection.source]?.some(({ id }) => id === selection.id);

export const Model = Schema.Struct({
  feed: HomeFeed,
  // Undefined while a cache is being checked, null after a cache miss.
  filesIndex: Schema.UndefinedOr(Schema.NullOr(FileIndex)),
  tasksVersion: Schema.UndefinedOr(Schema.NullOr(TaskSnapshot.fields.version)),
  request: Schema.NullOr(Schema.String),
  refreshQueued: Schema.NullOr(Schema.Literals(["all", "tasks"])),
});
type Model = typeof Model.Type;

export const initial: Model = {
  feed: {},
  filesIndex: undefined,
  tasksVersion: undefined,
  request: null,
  refreshQueued: null,
};

export const withoutInitialItems = (model: Model): Model => ({
  ...model,
  feed: { ...model.feed, tasks: null, documents: null },
  filesIndex: null,
  tasksVersion: null,
  request: null,
  refreshQueued: null,
});

export const Message = defineMessageUnion({
  RefreshRequested: {},
  TasksRefreshRequested: {},
  TasksCacheMissed: {},
  TasksSnapshotChanged: { snapshot: TaskSnapshot },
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

export const hasLocalSource = (model: Model, source: HomeSource) =>
  (source === "tasks" && model.tasksVersion != null) ||
  (source === "documents" && model.filesIndex != null);

const uncoveredSources = (model: Model): HomeRequestSource | null => {
  const tasks = hasLocalSource(model, "tasks");
  const documents = hasLocalSource(model, "documents");
  if (tasks && documents) return "mail";
  if (tasks) return "documents-and-mail";
  if (documents) return "tasks-and-mail";
  return null;
};

const load = (
  model: Model,
  source: HomeSource | null,
): Update.Return<Model, Message> => {
  if (source === null) {
    if (model.filesIndex === undefined || model.tasksVersion === undefined)
      return { model };
  } else if (hasLocalSource(model, source)) return { model };
  const request = crypto.randomUUID();
  return {
    model: { ...model, request, refreshQueued: null },
    commands: [Load({ request, source: source ?? uncoveredSources(model) })],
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
        ? { model: { ...next, refreshQueued: "all" as const } }
        : load(next, null);
    },
    TasksRefreshRequested: () => {
      if (model.tasksVersion !== null || model.filesIndex === undefined)
        return { model };
      return model.request
        ? { model: { ...model, refreshQueued: model.refreshQueued ?? "tasks" } }
        : load(model, "tasks");
    },
    TasksCacheMissed: () => ({
      model:
        model.tasksVersion === undefined
          ? { ...model, tasksVersion: null }
          : model,
    }),
    TasksSnapshotChanged: ({ snapshot: { version, tasks } }) => ({
      model:
        model.tasksVersion != null && version <= model.tasksVersion
          ? model
          : {
              ...model,
              tasksVersion: version,
              feed: { ...model.feed, tasks: projectActiveTasks(tasks) },
            },
    }),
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
      // A response already in flight may reflect grants that just changed.
      const next = { ...model, feed, request: null, refreshQueued: null };
      return refresh ? load(next, null) : { model: next };
    },
    Retried: ({ source }) => (model.request ? { model } : load(model, source)),
    Loaded: ({ request, feed: response }) => {
      if (model.request !== request) return { model };
      const { documents, tasks, ...feed } = response;
      const next = {
        ...model,
        request: null,
        refreshQueued: null,
        feed: {
          ...model.feed,
          ...feed,
          ...(documents !== undefined && !hasLocalSource(model, "documents")
            ? { documents }
            : {}),
          ...(tasks !== undefined && !hasLocalSource(model, "tasks")
            ? { tasks }
            : {}),
        },
      };
      return model.refreshQueued
        ? load(next, model.refreshQueued === "all" ? null : "tasks")
        : { model: next };
    },
    SessionExpired: () => ({ model }),
    Left: () => ({
      model: {
        ...model,
        filesIndex: model.filesIndex ?? undefined,
        request: null,
        refreshQueued: null,
      },
    }),
    ReturnedToList: ({ selection }) => ({
      model,
      commands: [FocusList({ selection })],
    }),
    FocusedList: () => ({ model }),
  });

type WorkspaceHome = {
  tasks: readonly WorkspaceRecord[];
  documents: readonly WorkspaceRecord[];
  loading: boolean;
  includesInitial: boolean;
};

type WorkspaceRecord = {
  id: string;
  title: string;
  updatedAt: number;
  workspaceId: string;
  workspaceName?: string;
  initial: boolean;
};

const recentFirst = (
  a: { updatedAt: number; id: string },
  b: { updatedAt: number; id: string },
) => b.updatedAt - a.updatedAt || compareBinary(b.id, a.id);

export const workspaceHome = (
  feed: HomeFeed,
  sources: readonly ItemSource[] | null,
  sync: Readonly<Record<string, WorkspaceItemSync>>,
  now: number,
  activeWorkspaceIds: readonly string[] | null = null,
): WorkspaceHome | null => {
  if (!sources) {
    return activeWorkspaceIds === null
      ? null
      : { tasks: [], documents: [], loading: true, includesInitial: false };
  }
  const active = sources
    .filter(
      (source) =>
        includesWorkspace(activeWorkspaceIds, source.workspaceId) &&
        readableSource(source, sync[source.workspaceId]),
    )
    .map((source) => ({
      ...source,
      id: source.workspaceId,
      name: source.name ?? (source.initial ? "Personal" : source.workspaceId),
    }));
  if (active.length === 1 && active[0]?.initial) return null;
  const tasks: WorkspaceRecord[] = [];
  const documents: WorkspaceRecord[] = [];
  let loading = false;
  for (const source of active) {
    const { initial, workspaceId } = source;
    const snapshot = sourceSnapshot(source, sync[workspaceId]);
    const taskIndex = tasksFromItems(snapshot);
    const fileIndex = filesFromItems(snapshot);
    const scoped = {
      initial,
      workspaceId,
      ...(active.length > 1
        ? { workspaceName: workspaceSourceLabel(source, active) }
        : {}),
    };
    const assigned = taskIndex
      ? projectActiveTasks(taskIndex.tasks)
      : initial
        ? feed.tasks
        : null;
    const recent = fileIndex
      ? projectRecentDocuments(fileIndex.files, now)
      : initial
        ? feed.documents
        : null;
    tasks.push(...(assigned ?? []).map((task) => ({ ...task, ...scoped })));
    documents.push(...(recent ?? []).map((file) => ({ ...file, ...scoped })));
    loading ||= sync[workspaceId]?.status === "syncing";
  }
  return {
    includesInitial: active.some(({ initial }) => initial),
    tasks: tasks.sort(recentFirst).slice(0, homeItemLimit),
    documents: documents.sort(recentFirst).slice(0, homeItemLimit),
    loading,
  };
};

const listView = Submodel.defineView<
  Model,
  Message,
  { selection: HomeSelection | null; scoped: WorkspaceHome | null }
>((model, { selection, scoped }, h) => {
  const rows = HomeSource.literals
    .flatMap((source) =>
      (scoped && source !== "mail"
        ? scoped[source]
        : (model.feed[source] ?? [])
      ).map((record) => ({ ...record, source })),
    )
    .sort(recentFirst);
  const loading =
    Boolean(scoped?.loading) ||
    HomeSource.literals.some(
      (source) =>
        (!scoped || source === "mail") && model.feed[source] === undefined,
    );
  const feedback = HomeSource.literals.flatMap((source) =>
    model.feed[source] === null &&
    (!scoped || scoped.includesInitial || source === "mail")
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
            ? scoped
              ? collection(
                  {
                    layout: "list",
                    rows,
                    key: (row) =>
                      `${row.source}/${"workspaceId" in row ? row.workspaceId : "mail"}/${row.id}`,
                    row: (row) => ({
                      href: recordPath(row),
                      linkAttributes:
                        selection && recordPath(row) === recordPath(selection)
                          ? [h.AriaCurrent("page")]
                          : [],
                      title: row.title,
                      media: outlineIcon(h, recordIconPaths[row.source]),
                      ...("workspaceName" in row &&
                      typeof row.workspaceName === "string"
                        ? { description: h.span([], [row.workspaceName]) }
                        : {}),
                    }),
                  },
                  h,
                )
              : navigationLinks(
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
  scoped: WorkspaceHome | null,
  toParentMessage: (message: Message) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
  invitationLabel?: string,
) =>
  workspace(
    {
      className: "home-workspace",
      layout: "split",
      header: screenHeader(
        {
          title: "Home",
          endControls: invitationLabel
            ? [
                h.a(
                  [h.Href(settingsSectionPath("workspaces"))],
                  [invitationLabel],
                ),
              ]
            : [],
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
        viewInputs: { selection, scoped },
        toParentMessage,
      }),
      detail,
      hasSelection: selection !== null,
    },
    h,
  );
