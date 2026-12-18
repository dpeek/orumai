import {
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
import { Mount } from "foldkit";
import type { Html, HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import type { DetailCollections } from "./detail-collections.ts";
import {
  itemCatalog,
  type ItemKind,
  type ItemSummary,
} from "./items-contract.ts";
import { itemHref } from "./item-paths.ts";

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
              linkAttributes: [h.AriaDescription(itemLabel(row.kind))],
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
) => h.div([h.Class("task-property-strip")], [...children]);

const DetailMessage = defineMessageUnion({ FocusUpdated: {} });
export const FocusDetail = Mount.define("FocusItemDetail", {
  messages: [DetailMessage.FocusUpdated],
  execute: ({ element }) =>
    Effect.sync(() => {
      if (element instanceof HTMLElement)
        element.focus({ preventScroll: true });
      return DetailMessage.FocusUpdated();
    }),
});

export type ItemDetailInputs = {
  related: (id: string, collections?: DetailCollections) => Html;
};

export const itemDetailContent = <Message>(
  children: Html[],
  h: HtmlBuilder<Message>,
  { key, scrollable }: { key?: string; scrollable?: boolean } = {},
) =>
  h.div(
    [
      ...(key ? [h.Key(key)] : []),
      h.Class(
        scrollable
          ? "workspace-results item-detail-content"
          : "item-detail-content",
      ),
    ],
    children,
  );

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
    kind: ItemSummary["kind"];
    embedded?: boolean;
    header?: Html;
    body: DetailBody;
    dialog?: Html;
  },
  h: HtmlBuilder<Message | typeof DetailMessage.Type>,
): Html => {
  const { id, kind, body } = props;
  return h.section(
    [
      h.Key(id),
      h.Class(
        `${props.embedded ? "embedded-detail" : "workspace-detail"} item-detail ${kind}-detail`,
      ),
      h.AriaLabel(`${itemLabel(kind)} details`),
      ...(props.embedded ? [] : [h.Tabindex(-1), h.OnMount(FocusDetail())]),
    ],
    [
      props.header ?? h.empty,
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
      props.dialog ?? h.empty,
    ],
  );
};
