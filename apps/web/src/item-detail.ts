import { Html as BrowserHtml } from "effect/ui/html";
import type { View } from "effect/ui";
import {
  attribute,
  applyAttributes,
  key as elementKey,
  onMount,
} from "@orumai/ui/view-attributes";
import {
  ActionMenu,
  DetailToolbar,
  ToolbarAction,
  backIconPaths,
  ellipsisIconPaths,
  collection,
  detailSection,
  filesIconPaths,
  linkIconPaths,
  mailIconPaths,
  outlineIcon,
  peopleIconPaths,
  squareChartGanttIconPaths,
  taskIconPaths,
} from "@orumai/ui";
import { Effect } from "effect";
import { Mount as ElementMount } from "effect/ui";
import { UiSchema as MessageSchema } from "effect/ui";
import type { DetailCollections } from "./detail-collections.ts";
import {
  itemCatalog,
  type ItemKind,
  type ItemSummary,
} from "./items-contract.ts";
import { itemHref } from "./item-paths.ts";

type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

export const itemIcons = {
  contact: peopleIconPaths,
  file: filesIconPaths,
  link: linkIconPaths,
  tag: [
    "M3 4a1 1 0 0 1 1-1h7l10 10a2 2 0 0 1 0 2.8L15.8 21a2 2 0 0 1-2.8 0L3 11Z",
    "M7.5 7.5h.01",
  ],
  project: squareChartGanttIconPaths,
  task: taskIconPaths,
  view: ["M6 4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17l-6-4-6 4V4Z"],
  mail: mailIconPaths,
} satisfies Record<ItemKind | "mail", readonly string[]>;
export const itemLabel = (kind: ItemKind | "mail") =>
  kind === "mail" ? "Mail" : itemCatalog[kind].label;
export const itemSearchLabel = "Search items";
export const itemKey = ({ kind, id }: ItemSummary) => `${kind}-${id}`;

export const itemLink = <Message>(
  { kind, title }: { kind: ItemKind | "mail"; title: string },
  href: string,
  h: HtmlBuilder<Message>,
) => ({
  href,
  title,
  media: outlineIcon(h, itemIcons[kind]),
});

export const itemListSection = <Row extends ItemSummary, Message>(
  {
    rows,
    key,
    href = itemHref,
    action,
    empty,
    ...section
  }: {
    title: string;
    count?: number;
    actions?: readonly Html[];
    rows: readonly Row[];
    key: (row: Row) => string;
    href?: (row: Row) => string;
    action?: (row: Row) => Html;
    empty?: Html;
  },
  h: HtmlBuilder<Message>,
) =>
  detailSection(
    {
      ...section,
      content: [
        collection(
          {
            layout: "list",
            rows,
            key,
            row: (row) => ({
              ...itemLink(row, href(row), h),
              linkAttributes: [
                attribute("aria-description", itemLabel(row.kind)),
              ],
            }),
            action,
            empty,
          },
          h,
        ),
      ],
    },
    h,
  );

export const itemPropertyStrip = <Message>(
  children: readonly Html[],
  h: HtmlBuilder<Message>,
) => h.div.class("task-property-strip").children([...children]);

const DetailMessage = MessageSchema.TaggedEnum({ FocusUpdated: {} });
export const FocusDetail = ElementMount.make(
  "FocusItemDetail",
  {},
  (element: Element) =>
    Effect.sync(() => {
      if (element instanceof HTMLElement)
        (
          element.querySelector<HTMLElement>(
            ':scope > [data-slot="detail-toolbar"] [data-slot="toolbar-start"] :is(a, button)',
          ) ?? element
        ).focus({ preventScroll: true });
      return DetailMessage.FocusUpdated();
    }),
);

export type ItemDetailInputs = {
  related: (id: string, collections?: DetailCollections) => Html;
};

export const itemDetailContent = <Message>(
  children: Html[],
  h: HtmlBuilder<Message>,
  { key, scrollable }: { key?: string; scrollable?: boolean } = {},
) =>
  applyAttributes(h.div, [
    ...(key ? [elementKey(key)] : []),
    attribute(
      "class",
      scrollable
        ? "workspace-results item-detail-content"
        : "item-detail-content",
    ),
  ]).children(children);

type DetailBody =
  | { status: Html }
  | {
      sections: readonly Html[];
      related: ItemDetailInputs["related"] | null;
      collections?: DetailCollections;
    };

export const itemDetail = <Message>(
  props: {
    id: string;
    kind: ItemSummary["kind"] | undefined;
    embedded?: boolean;
    header?: Html;
    toolbar?: Html;
    feedback?: Html;
    body: DetailBody;
    dialog?: Html;
  },
  h: HtmlBuilder<Message | typeof DetailMessage.Type>,
): Html => {
  const { id, kind, body } = props;
  return applyAttributes(h.section, [
    elementKey(id),
    attribute(
      "class",
      `${props.embedded ? "embedded-detail" : "workspace-detail"} item-detail${kind ? ` ${kind}-detail` : ""}`,
    ),
    attribute(
      "aria-label",
      `${kind ? itemLabel(kind) : "Workspace item"} details`,
    ),
    ...(props.embedded
      ? []
      : [attribute("tabindex", -1), onMount(FocusDetail())]),
  ]).children([
    props.toolbar ?? props.header ?? null,
    props.feedback ?? null,
    "status" in body
      ? body.status
      : itemDetailContent(
          [
            ...body.sections,
            ...(body.related ? [body.related(id, body.collections)] : []),
          ],
          h,
          { key: id },
        ),
    props.dialog ?? null,
  ]);
};

export type DetailChrome = {
  navigation?: () => Html;
  workspaceLabel?: string;
};

export const itemTitle = <Message>(title: string, h: HtmlBuilder<Message>) =>
  h.h1.class("item-detail-title").children([title]);

export const detailProvenance = <Message>(
  label: string | undefined,
  h: HtmlBuilder<Message>,
) => (label ? h.p.class("detail-workspace-name").children([label]) : null);

export const itemDetailNavigation = <Message>(
  props: { split?: boolean; label: string } & (
    | { href: string; onPress?: never }
    | { href?: never; onPress: NoInfer<Message> }
  ),
  h: HtmlBuilder<Message>,
) =>
  ToolbarAction(
    {
      key: "detail-navigation",
      label: props.split ? "Close details" : props.label,
      iconPaths: props.split ? ["m6 6 12 12M18 6 6 18"] : backIconPaths,
      iconOnly: true,
      ...(props.href === undefined
        ? { onPress: props.onPress }
        : { href: props.href }),
    },
    h,
  );

export const itemDetailToolbar = <Message>(
  kind: ItemKind | undefined,
  props: Omit<Parameters<typeof DetailToolbar<Message>>[0], "label">,
  h: HtmlBuilder<Message>,
) =>
  DetailToolbar(
    { label: `${kind ? itemLabel(kind) : "Workspace item"} actions`, ...props },
    h,
  );

export const detailMore = <Message>(
  menuId: string,
  actions: readonly {
    label: string;
    iconPaths: readonly string[];
    disabled?: boolean;
    destructive?: boolean;
    message: NoInfer<Message>;
  }[],
  h: HtmlBuilder<Message>,
) =>
  actions.length
    ? ActionMenu(h, {
        key: menuId,
        props: {
          menuId,
          label: "More actions",
          open: null,
          contextLabel: null,
          rowLinkId: null,
          hideRowTrigger: false,
          triggerSize: "icon-sm",
          triggers: [
            {
              label: "More actions",
              title: "More actions",
              iconPaths: ellipsisIconPaths,
            },
          ],
          content: {
            items: actions.map(({ message: _, ...action }) => ({
              ...action,
              action: action.label,
            })),
            options: { side: "bottom", align: "end" },
          },
        },
        onEmit: (event) =>
          event._tag === "Picked"
            ? actions.find(({ label }) => label === event.action)?.message
            : undefined,
      })
    : null;
