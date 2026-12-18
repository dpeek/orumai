import {
  backIcon,
  button,
  buttonClassName,
  outlineIcon,
  skeleton,
  toolbar,
} from "@orumai/ui";
import { Effect, Queue, Schema, Stream } from "effect";
import * as Command from "foldkit/command";
import type { Attribute, Html, HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import * as Mount from "foldkit/mount";

export const creationDialogId = "workspace-create-dialog";

export type ScreenSwitcherSlot = (placement: "sidebar" | "compact") => Html;
export type ScreenSwitcherInputs = { screenSwitcher: ScreenSwitcherSlot };

export const workspaceSourceLabel = (
  { id, name, initial }: { id: string; name: string; initial?: boolean },
  sources: readonly { id: string; name: string }[],
) => {
  const matches = sources.filter((source) => source.name === name);
  if (!matches.some((source) => source.id !== id)) return name;
  if (initial) return `${name} (personal)`;
  const suffix = id.slice(-8);
  return `${name} (${matches.some((source) => source.id !== id && source.id.endsWith(suffix)) ? id : suffix})`;
};

export const workspaceTagGroups = <
  Workspace extends {
    id: string;
    name: string;
    initial: boolean;
    tags: readonly unknown[];
  },
>(
  workspaces: readonly Workspace[],
) => {
  const tagged = workspaces.filter(({ tags }) => tags.length);
  return tagged.map((workspace) => ({
    ...workspace,
    label:
      tagged.length > 1 ? workspaceSourceLabel(workspace, tagged) : undefined,
  }));
};

// Key the marker by page so each mount asks for more at most once.
export const observeListEnd = <Message>(
  element: Element,
  viewStateChanges: Stream.Stream<Mount.ViewState>,
  message: Message,
) =>
  viewStateChanges.pipe(
    Stream.switchMap((state) =>
      state === "Paused"
        ? Stream.empty
        : Stream.callback<Message>((queue) =>
            Effect.acquireRelease(
              Effect.sync(() => {
                const observer = new IntersectionObserver(
                  (entries) => {
                    if (entries.some((entry) => entry.isIntersecting))
                      Queue.offerUnsafe(queue, message);
                  },
                  {
                    root: element.parentElement,
                    rootMargin: "0px 0px 384px",
                  },
                );
                observer.observe(element);
                return observer;
              }),
              (observer) => Effect.sync(() => observer.disconnect()),
            ).pipe(Effect.andThen(Effect.never)),
          ),
    ),
    Stream.take(1),
  );

export const workspaceRetryButton = <Message>(
  onClick: Message,
  h: HtmlBuilder<Message>,
) =>
  button(
    { variant: "outline", size: "sm", onClick, children: ["Try again"] },
    h,
  );

export const workspaceListSkeleton = <Message>(h: HtmlBuilder<Message>) =>
  h.ul(
    [h.Class("workspace-list-skeleton"), h.AriaHidden(true)],
    Array.from({ length: 4 }, (_, index) =>
      h.li(
        [h.Key(String(index))],
        [skeleton(index % 2 ? "md" : "lg", h), skeleton("sm", h)],
      ),
    ),
  );

export const screenHeaderClassName = (pane?: "detail", className?: string) =>
  [
    pane === "detail" ? "workspace-detail-header" : "workspace-header",
    "workspace-screen-header",
    className,
  ]
    .filter(Boolean)
    .join(" ");

export const screenHeader = <Message>(
  props: {
    title?: string;
    titleIsScreenName?: boolean;
    pane?: "detail";
    className?: string;
    attributes?: readonly Attribute<Message>[];
    navigation?: readonly Html[];
    screenSwitcher?: ScreenSwitcherSlot;
    controls?: readonly Html[];
    viewControls?: readonly Html[];
    endControls?: readonly Html[];
    viewControlsBelow?: boolean;
    primaryAction?: Html;
    feedback?: readonly Html[];
  },
  h: HtmlBuilder<Message>,
) => {
  const title = props.title
    ? h.h1(
        [
          h.Title(props.title),
          ...(props.titleIsScreenName
            ? [h.DataAttribute("workspace-screen-title", "")]
            : []),
        ],
        [props.title],
      )
    : h.empty;
  return h.header(
    [
      h.Class(screenHeaderClassName(props.pane, props.className)),
      ...(props.pane === "detail" ? [h.Key("workspace-detail-header")] : []),
      h.Tabindex(-1),
      ...(props.attributes ?? []),
    ],
    [
      toolbar(
        {
          start: [
            ...(props.navigation ?? []),
            props.screenSwitcher?.("compact") ?? h.empty,
            title,
            ...(props.controls ?? []),
          ],
          controls: props.viewControls,
          controlsAfterEnd: props.viewControlsBelow,
          end: [
            ...(props.endControls ?? []),
            ...(props.primaryAction ? [props.primaryAction] : []),
          ],
        },
        h,
      ),
      ...(props.feedback ?? []),
    ],
  );
};

export const screenHeaderBack = <Message>(
  props: {
    href: string;
    label: string;
    attributes?: readonly Attribute<Message>[];
  },
  h: HtmlBuilder<Message>,
) =>
  h.a(
    [
      h.Href(props.href),
      h.Class(buttonClassName({ variant: "ghost", size: "icon-sm" })),
      h.DataAttribute("slot", "button"),
      h.AriaLabel(props.label),
      h.Title(props.label),
      ...(props.attributes ?? []),
    ],
    [backIcon(h)],
  );

export const workspaceSidebarHeader = <Message>(
  switcher: ScreenSwitcherSlot,
  h: HtmlBuilder<Message>,
  actions: readonly Html[] = [],
): Html =>
  h.div(
    [h.Class("workspace-sidebar-header")],
    [switcher("sidebar"), ...actions],
  );

export const workspace = <Message>(
  props: {
    className: string;
    attributes?: readonly Attribute<Message>[];
    layout?: "stacked" | "split";
    header: Html;
    detailHeader?: Html;
    sidebar?: {
      switcher: ScreenSwitcherSlot;
      content: Html;
      actions?: readonly Html[];
    };
    list: Html;
    detail?: Html;
    hasSelection: boolean;
    sheet?: Html;
    dialog?: Html;
  },
  h: HtmlBuilder<Message>,
): Html =>
  h.div(
    [
      h.Class(
        `workspace ${props.className}${props.layout ? ` workspace-${props.layout}` : ""}`,
      ),
      ...(props.hasSelection ? [h.DataAttribute("panel", "")] : []),
      ...(props.attributes ?? []),
    ],
    [
      ...(props.sidebar
        ? [
            workspaceSidebarHeader(
              props.sidebar.switcher,
              h,
              props.sidebar.actions,
            ),
          ]
        : []),
      props.header,
      props.detailHeader ?? h.empty,
      ...(props.sidebar
        ? [h.div([h.Class("workspace-sidebar")], [props.sidebar.content])]
        : []),
      props.list,
      ...(props.detail ? [props.detail] : []),
      ...(props.sheet ? [props.sheet] : []),
      ...(props.dialog ? [props.dialog] : []),
    ],
  );

export const workspaceDrawerMedia = "(max-width: 64rem)";

export const workspaceSplitMedia = "(min-width: 72rem)";
const columnsIconPath =
  "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM12 3v18";
const listIconPath = "M3 6h18M3 12h12M3 18h18";

export const workspaceLayoutAction = (split: boolean) =>
  split
    ? { label: "Show list only", paths: [listIconPath] }
    : { label: "Show split view", paths: [columnsIconPath] };

export const WorkspaceLayout = Schema.Struct({
  wide: Schema.Boolean,
  split: Schema.Boolean,
});

export const isWorkspaceSplit = ({
  wide,
  split,
}: typeof WorkspaceLayout.Type) => wide && split;

export const workspaceLayoutMessages = {
  ChangedLayoutWidth: { wide: Schema.Boolean },
  FinishedSavingSplitView: {},
};
const LayoutMessage = defineMessageUnion(workspaceLayoutMessages);

export const readWorkspaceLayout = (
  key: string,
  defaultSplit = false,
): typeof WorkspaceLayout.Type => ({
  wide: matchMedia(workspaceSplitMedia).matches,
  split: Effect.try(() => {
    const stored = localStorage.getItem(key);
    return stored === null ? defaultSplit : stored === "true";
  }).pipe(
    Effect.orElseSucceed(() => defaultSplit),
    Effect.runSync,
  ),
});

export const SaveWorkspaceSplitView = Command.define("SaveWorkspaceSplitView", {
  args: { key: Schema.String, split: Schema.Boolean },
  messages: [LayoutMessage.FinishedSavingSplitView],
  execute: ({ key, split }) =>
    Effect.try(() => localStorage.setItem(key, String(split))).pipe(
      Effect.ignore,
      Effect.as(LayoutMessage.FinishedSavingSplitView()),
    ),
});

const watchWorkspaceWidth = () => {
  const media = matchMedia(workspaceSplitMedia);
  return Stream.fromEventListener<MediaQueryListEvent>(media, "change").pipe(
    Stream.map(({ matches }) => matches),
    Stream.prepend([media.matches]),
    Stream.map((wide) => LayoutMessage.ChangedLayoutWidth({ wide })),
  );
};

// Key workspace roots that share a container so navigation remounts the watcher.
export const WatchWorkspaceWidth = Mount.defineStream("WatchWorkspaceWidth", {
  messages: [LayoutMessage.ChangedLayoutWidth],
  execute: watchWorkspaceWidth,
});

export const workspaceLayoutButton = <Message>(
  layout: typeof WorkspaceLayout.Type,
  onClick: Message,
  h: HtmlBuilder<Message>,
  disabled = false,
) => {
  if (!layout.wide) return h.empty;
  const { label, paths } = workspaceLayoutAction(layout.split);
  return button(
    {
      size: "icon-sm",
      variant: "ghost",
      ariaLabel: label,
      disabled,
      onClick,
      children: [outlineIcon(h, paths)],
    },
    h,
  );
};
