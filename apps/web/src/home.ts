import { workspacePath } from "@orumai/core";
import {
  alert,
  button,
  filesIconPaths,
  item,
  itemGroup,
  mailIconPaths,
  navigationLinks,
  outlineIcon,
  Sheet,
  spinner,
  taskIconPaths,
  visuallyHiddenStatus,
} from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import { Command, Submodel, Update } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import { filePath } from "./files-contract.ts";
import { homeApi, HomeFeed, HomeSource } from "./home-contract.ts";
import { mailMessagePage } from "./inbox-contract.ts";
import { taskDueDateLabel, statusOptions } from "./task-properties-view.ts";
import { taskPath } from "./tasks-contract.ts";
import { screenHeader, workspace } from "./workspace.ts";

export const HomeView = Schema.Literals(["all", ...HomeSource.literals]);
export type HomeView = typeof HomeView.Type;
export const homeViewFor = (fragment: string | undefined): HomeView =>
  Schema.is(HomeView)(fragment) ? fragment : "all";

export const homeIconPaths = [
  "m3 10 9-7 9 7v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z",
  "M9 21v-7h6v7",
] as const;

const sources = {
  tasks: {
    label: "Tasks",
    icon: taskIconPaths,
    empty: "No active tasks assigned to you.",
  },
  documents: {
    label: "Documents",
    icon: filesIconPaths,
    empty: "No documents changed in the past 14 days.",
  },
  mail: {
    label: "Mail",
    icon: mailIconPaths,
    empty: "No unread Inbox conversations.",
  },
} as const;

export const Model = Schema.Struct({
  feed: HomeFeed,
  request: Schema.NullOr(Schema.String),
  refreshQueued: Schema.Boolean,
  drawer: Sheet.Model,
});
type Model = typeof Model.Type;

export const initial: Model = {
  feed: {},
  request: null,
  refreshQueued: false,
  drawer: Sheet.init({ id: "home-views" }),
};

export const Message = defineMessageUnion({
  RefreshRequested: {},
  Retried: { source: HomeSource },
  Loaded: { request: Schema.String, feed: HomeFeed },
  SessionExpired: { request: Schema.String },
  Left: {},
  GotDrawerMessage: { message: Sheet.Message },
});
type Message = typeof Message.Type;

const decodeFeed = Schema.decodeUnknownSync(HomeFeed);
const Load = Command.define("LoadHome", {
  args: { request: Schema.String, source: Schema.NullOr(HomeSource) },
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
          feed: source
            ? { [source]: null }
            : { tasks: null, documents: null, mail: null },
        }),
      ),
    ),
});

const load = (
  model: Model,
  source: HomeSource | null,
): Update.Return<Model, Message> => {
  const request = crypto.randomUUID();
  return {
    model: { ...model, request, refreshQueued: false },
    commands: [Load({ request, source })],
  };
};

const toDrawerMessage = (message: typeof Sheet.Message.Type) =>
  Message.GotDrawerMessage({ message });
export const closeDrawer = () =>
  toDrawerMessage(Sheet.Message.RequestedClose());
const foldDrawer = Update.foldChild({
  update: Sheet.update,
  read: (model: Model) => Option.some(model.drawer),
  write: (model, drawer) => ({ ...model, drawer }),
  toParentMessage: toDrawerMessage,
  foldOutMessage: () => (model) => ({ model }),
});

export const update = (
  model: Model,
  message: Message,
): Update.Return<Model, Message> =>
  Message.match(message, {
    RefreshRequested: () =>
      model.request
        ? { model: { ...model, refreshQueued: true } }
        : load(model, null),
    Retried: ({ source }) => (model.request ? { model } : load(model, source)),
    Loaded: ({ request, feed }) => {
      if (model.request !== request) return { model };
      const next = {
        ...model,
        request: null,
        feed: { ...model.feed, ...feed },
      };
      return model.refreshQueued ? load(next, null) : { model: next };
    },
    SessionExpired: () => ({ model }),
    Left: () => ({ model: { ...model, request: null, refreshQueued: false } }),
    GotDrawerMessage: ({ message }) => foldDrawer(model, message),
  });

const homeNavigation = (view: HomeView, h: HtmlBuilder<Message>) =>
  navigationLinks(
    {
      label: "Home views",
      variant: "sidebar",
      destinations: [
        {
          href: workspacePath,
          label: "All",
          icon: outlineIcon(h, homeIconPaths),
          current: view === "all",
        },
        ...HomeSource.literals.map((source) => ({
          href: `${workspacePath}#${source}`,
          label: sources[source].label,
          icon: outlineIcon(h, sources[source].icon),
          current: view === source,
        })),
      ],
    },
    h,
  );

const homeRows = (feed: HomeFeed, view: HomeView) => {
  const rows = [
    ...(feed.tasks ?? []).map((task) => ({
      ...task,
      source: "tasks" as const,
      href: taskPath(task.id),
      description: [
        "Assigned to you",
        statusOptions.find(({ value }) => value === task.status)?.label,
        task.dueOn ? `Due ${taskDueDateLabel(task.dueOn)}` : null,
      ]
        .filter(Boolean)
        .join(" · "),
    })),
    ...(feed.documents ?? []).map((document) => ({
      ...document,
      source: "documents" as const,
      href: filePath(document.id),
      description: "Recently changed",
    })),
    ...(feed.mail ?? []).map((conversation) => ({
      ...conversation,
      source: "mail" as const,
      href: mailMessagePage("inbox", conversation.id),
      description: "Unread",
    })),
  ];
  // Stable sort retains source order and the store's ID order for equal times.
  return view === "all"
    ? rows.sort((a, b) => b.updatedAt - a.updatedAt)
    : rows.filter(({ source }) => source === view);
};

export const view = Submodel.defineView<Model, Message, { view: HomeView }>(
  (model, { view }, h) => {
    const rows = homeRows(model.feed, view);
    const visibleSources = view === "all" ? HomeSource.literals : [view];
    const loading = visibleSources.some(
      (source) => model.feed[source] === undefined,
    );
    const feedback = visibleSources.flatMap((source) => {
      const entries = model.feed[source];
      const { label, empty } = sources[source];
      if (entries === null)
        return [
          alert(
            {
              message: `Could not load ${label.toLowerCase()}.`,
              severity: "error",
              announcement: "status",
              action: button(
                {
                  variant: "outline",
                  size: "sm",
                  onClick: Message.Retried({ source }),
                  ariaLabel: `Retry ${label.toLowerCase()}`,
                  disabled: model.request !== null,
                  children: ["Retry"],
                },
                h,
              ),
            },
            h,
          ),
        ];
      return entries?.length === 0 ? [h.p([], [empty])] : [];
    });
    return workspace(
      {
        className: "home-workspace",
        layout: "stacked",
        header: screenHeader(
          {
            title: "Home",
            navigation: [
              h.div(
                [h.Class("workspace-drawer-trigger")],
                [
                  button(
                    {
                      variant: "ghost",
                      size: "icon-sm",
                      ariaLabel: `Home views, current view: ${view === "all" ? "All" : sources[view].label}`,
                      dialogId: model.drawer.id,
                      onClick: toDrawerMessage(Sheet.Message.RequestedOpen()),
                      children: [outlineIcon(h, ["M4 6h16M4 12h16M4 18h16"])],
                    },
                    h,
                  ),
                ],
              ),
            ],
            feedback: [
              visuallyHiddenStatus(
                !loading && model.request ? "Refreshing Home…" : null,
                h,
              ),
            ],
          },
          h,
        ),
        sidebar: { title: "Home", content: homeNavigation(view, h) },
        list: h.div(
          [h.Class("workspace-list")],
          [
            h.div(
              [h.Class("workspace-results")],
              [
                rows.length
                  ? itemGroup(
                      rows.map((row) =>
                        item(
                          {
                            key: `${row.source}-${row.id}`,
                            href: row.href,
                            title: row.title,
                            media: outlineIcon(h, sources[row.source].icon),
                            description: h.span([], [row.description]),
                          },
                          h,
                        ),
                      ),
                      h,
                    )
                  : h.empty,
                h.div(
                  [h.Class("home-source-feedback")],
                  [
                    ...(loading ? [spinner("Loading Home…", h)] : []),
                    ...feedback,
                  ],
                ),
              ],
            ),
          ],
        ),
        hasSelection: false,
        sheet: Sheet.sheet(
          {
            model: model.drawer,
            title: "Home views",
            content: homeNavigation(view, h),
            toParentMessage: toDrawerMessage,
          },
          h,
        ),
      },
      h,
    );
  },
);
