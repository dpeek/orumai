import {
  filesIconPaths,
  linkIconPaths,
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
import { filePath } from "./files-contract.ts";
import {
  itemCatalog,
  itemKinds,
  type ItemKind,
  type ItemSummary,
  savedLinkPath,
  tagPath,
} from "./items-contract.ts";
import { savedViewPath } from "./saved-views-contract.ts";
import { contactPath } from "./people-contract.ts";
import { taskPath, taskProjectPath } from "./tasks-contract.ts";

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
} satisfies Record<ItemKind, readonly string[]>;
export const itemLabels = Object.fromEntries(
  itemKinds.map((kind) => [kind, itemCatalog[kind].label]),
) as Record<ItemKind, string>;
export const itemSearchLabel = "Search items";
const itemPaths = {
  contact: contactPath,
  file: filePath,
  link: savedLinkPath,
  tag: tagPath,
  project: taskProjectPath,
  task: taskPath,
  view: savedViewPath,
} satisfies Record<ItemKind, (id: string) => string>;

export const itemKey = ({ kind, id }: ItemSummary) => `${kind}-${id}`;

export const itemLink = <Message>(
  { id, kind, title }: ItemSummary,
  h: HtmlBuilder<Message>,
) => ({
  href: itemPaths[kind](id),
  title,
  media: outlineIcon(h, itemIcons[kind]),
});

export const itemRow = <Message>(
  row: ItemSummary,
  h: HtmlBuilder<Message>,
) => ({
  ...itemLink(row, h),
  linkAttributes: [h.AriaDescription(itemLabels[row.kind])],
});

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
      h.AriaLabel(`${itemLabels[kind]} details`),
      ...(props.embedded ? [] : [h.Tabindex(-1), h.OnMount(FocusDetail())]),
    ],
    [
      props.header ?? h.empty,
      "status" in body
        ? body.status
        : h.div(
            [h.Key(id), h.Class("item-detail-content")],
            [
              ...body.sections,
              ...(body.related ? [body.related(id, body.collections)] : []),
            ],
          ),
      props.dialog ?? h.empty,
    ],
  );
};
