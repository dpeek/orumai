import { Html as BrowserHtml } from "effect/ui/html";
import type { View } from "effect/ui";
import {
  type Attribute,
  applyAttributes,
  attribute,
  key,
} from "@orumai/ui/view-attributes";
import {
  backIcon,
  backIconPaths,
  button,
  buttonClassName,
  outlineIcon,
  skeleton,
  toolbar,
  ToolbarAction,
} from "@orumai/ui";
import { Effect, Queue, Schema, Stream } from "effect";
import * as Command from "./route-command.ts";
import { UiSchema as MessageSchema } from "effect/ui";
import { Component, Mount as ElementMount } from "effect/ui";

type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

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
export const observeListEnd = <Message>(element: Element, message: Message) =>
  Stream.callback<Message>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const observer = new IntersectionObserver(
          (entries) => {
            if (entries.some((entry) => entry.isIntersecting))
              Queue.offerUnsafe(queue, message);
          },
          { root: element.parentElement, rootMargin: "0px 0px 384px" },
        );
        observer.observe(element);
        return observer;
      }),
      (observer) => Effect.sync(() => observer.disconnect()),
    ).pipe(Effect.andThen(Effect.never)),
  ).pipe(Stream.take(1));

export const workspaceRetryButton = <Message>(
  onClick: Message,
  h: HtmlBuilder<Message>,
) =>
  button(
    { variant: "outline", size: "sm", onClick, children: ["Try again"] },
    h,
  );

export const workspaceListSkeleton = <Message>(h: HtmlBuilder<Message>) =>
  h.ul
    .class("workspace-list-skeleton")
    .attr("aria-hidden", `${true}`)
    .children(
      Array.from({ length: 4 }, (_, index) =>
        h.li
          .key(String(index))
          .children([skeleton(index % 2 ? "md" : "lg", h), skeleton("sm", h)]),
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
    ? applyAttributes(h.h1, [
        attribute("title", props.title),
        ...(props.titleIsScreenName
          ? [attribute("data-workspace-screen-title", "")]
          : []),
      ]).children([props.title])
    : null;
  return applyAttributes(h.header, [
    attribute("class", screenHeaderClassName(props.pane, props.className)),
    ...(props.pane === "detail" ? [key("workspace-detail-header")] : []),
    attribute("tabindex", -1),
    ...(props.attributes ?? []),
  ]).children([
    toolbar(
      {
        start: [
          ...(props.navigation ?? []),
          props.screenSwitcher?.("compact") ?? null,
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
  ]);
};

export const screenHeaderBack = <Message>(
  props: {
    href: string;
    label: string;
    attributes?: readonly Attribute<Message>[];
  },
  h: HtmlBuilder<Message>,
) =>
  applyAttributes(h.a, [
    attribute("href", props.href),
    attribute("class", buttonClassName({ variant: "ghost", size: "icon-sm" })),
    attribute("data-slot", "button"),
    attribute("aria-label", props.label),
    attribute("title", props.label),
    ...(props.attributes ?? []),
  ]).children([backIcon(h)]);

export const detailNavigation = <Message>(
  split: boolean,
  label: string,
  onPress: Message,
  h: HtmlBuilder<Message>,
) =>
  ToolbarAction(
    {
      key: "navigation",
      label: split ? "Close conversation" : label,
      iconPaths: split ? ["m6 6 12 12M18 6 6 18"] : backIconPaths,
      iconOnly: true,
      onPress,
    },
    h,
  );

const FocusDetailNavigation = ElementMount.make(
  "FocusDetailNavigation",
  {},
  (pane: HTMLElement) =>
    Effect.sync(() => {
      pane
        .querySelector<HTMLElement>('[data-slot="toolbar-start"] button')
        ?.focus({ preventScroll: true });
      return Component.noop;
    }),
);

export const workspaceSidebarHeader = <Message>(
  switcher: ScreenSwitcherSlot,
  h: HtmlBuilder<Message>,
  actions: readonly Html[] = [],
): Html =>
  h.div
    .class("workspace-sidebar-header")
    .children([switcher("sidebar"), ...actions]);

export const workspace = <Message>(
  props: {
    className: string;
    attributes?: readonly Attribute<Message>[];
    layout?: "stacked" | "split";
    header: Html;
    detailHeader?: Html;
    detailToolbar?: { key: string; view: Html };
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
  applyAttributes(h.div, [
    attribute(
      "class",
      `workspace ${props.className}${props.layout ? ` workspace-${props.layout}` : ""}`,
    ),
    ...(props.hasSelection ? [attribute("data-panel", "")] : []),
    ...(props.attributes ?? []),
  ]).children([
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
    props.detailHeader ?? null,
    ...(props.sidebar
      ? [h.div.class("workspace-sidebar").children([props.sidebar.content])]
      : []),
    props.list,
    ...(props.detailToolbar
      ? [
          h.div
            .key(props.detailToolbar.key)
            .class("workspace-detail-pane")
            .onMount(FocusDetailNavigation())
            .children([props.detailToolbar.view, props.detail]),
        ]
      : props.detail
        ? [props.detail]
        : []),
    ...(props.sheet ? [props.sheet] : []),
    ...(props.dialog ? [props.dialog] : []),
  ]);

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
const LayoutMessage = MessageSchema.TaggedEnum(workspaceLayoutMessages);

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
export const WatchWorkspaceWidth = ElementMount.makeStream(
  "WatchWorkspaceWidth",
  {},
  () => watchWorkspaceWidth(),
);

export const workspaceLayoutButton = <Message>(
  layout: typeof WorkspaceLayout.Type,
  onClick: Message,
  h: HtmlBuilder<Message>,
  disabled = false,
) => {
  if (!layout.wide) return null;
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
