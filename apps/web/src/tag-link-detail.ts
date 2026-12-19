import { Html as BrowserHtml } from "effect/ui/html";
import type { View } from "effect/ui";
import { Link } from "@orumai/core/links";
import {
  alert,
  button,
  buttonClassName,
  detailHeader,
  detailProperties,
  outlineIcon,
} from "@orumai/ui";
import { Schema } from "effect";
import {
  itemDetail,
  type ItemDetailInputs,
  itemIcons,
  itemKey,
  itemLabel,
  itemListSection,
} from "./item-detail.ts";
import { queryItemIndex } from "./item-query.ts";
import type { ItemIndex } from "./item-sync-contract.ts";
import { linksPage } from "./items-contract.ts";
import * as Links from "./links.ts";
import { searchPath } from "./search-contract.ts";
import { settingsSectionPath } from "./settings-route.ts";
import {
  type ScreenSwitcherInputs,
  screenHeader,
  screenHeaderBack,
  workspace,
} from "./workspace.ts";

type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const tagSections = <Message>(
  index: ItemIndex,
  id: string,
  name: string,
  h: HtmlBuilder<Message>,
  href?: (id: string) => string,
) => {
  const rows = queryItemIndex(index, { tagIds: [id], sort: "title" });
  return [
    detailHeader(
      {
        title: name,
        actions:
          index.source?.initial === false
            ? []
            : [
                h.a
                  .attr("href", settingsSectionPath("tags"))
                  .attr("data-slot", "button")
                  .class(buttonClassName({ variant: "quiet", size: "sm" }))
                  .children(["Manage tags"]),
              ],
      },
      h,
    ),
    itemListSection(
      {
        title: "Tagged items",
        count: rows.length,
        rows,
        // One item can also have a separate row in Related.
        key: (row) => `tagged-${itemKey(row)}`,
        href: href && ((row) => href(row.id)),
        empty: h.p.class("tag-empty").children(["No items have this tag."]),
      },
      h,
    ),
  ];
};

const linkSections = <Message>(
  url: string,
  savedAt: number | undefined,
  copyUrl: Message,
  h: HtmlBuilder<Message>,
) => [
  detailHeader(
    {
      title: new URL(url).hostname,
      actions: [
        h.a
          .attr("href", url)
          .attr("target", "_blank")
          .attr("rel", "noopener noreferrer")
          .attr("data-slot", "button")
          .class(buttonClassName({ variant: "outline", size: "sm" }))
          .children([outlineIcon(h, Links.openLinkIconPaths), "Open link"]),
        button(
          {
            variant: "ghost",
            size: "sm",
            onClick: copyUrl,
            children: [outlineIcon(h, Links.copyUrlIconPaths), "Copy URL"],
          },
          h,
        ),
      ],
    },
    h,
  ),
  detailProperties(
    [
      { label: "URL", value: url },
      ...(savedAt === undefined
        ? []
        : [{ label: "Saved", value: Links.savedLinkTime(savedAt, h) }]),
    ],
    h,
  ),
];

const isSavedUrl = Schema.is(Link.fields.url);

type TagLinkInputs<ParentMessage> = ItemDetailInputs & {
  kind: "tag" | "link";
  id: string;
  index: ItemIndex | null;
  failed: boolean;
  toLinksMessage: (message: Links.Message) => NoInfer<ParentMessage>;
  href?: (id: string) => string;
};

const tagLinkParts = <ParentMessage>(
  {
    kind,
    id,
    index,
    failed,
    related,
    toLinksMessage,
    href,
  }: TagLinkInputs<ParentMessage>,
  h: HtmlBuilder<ParentMessage | { readonly _tag: "FocusUpdated" }>,
) => {
  const record = index?.items.find(
    (item) => item.id === id && item.kind === kind,
  );
  const available =
    index && record && (kind === "tag" || isSavedUrl(record.title));
  const controls = [
    h.span
      .class("tag-link-label")
      .children([outlineIcon(h, itemIcons[kind]), itemLabel(kind)]),
  ];
  const feedback = [
    alert(
      {
        message: failed && available ? `Could not refresh this ${kind}.` : null,
        severity: "error",
        announcement: "status",
      },
      h,
    ),
  ];
  const body = available
    ? {
        sections:
          kind === "tag"
            ? tagSections(index, id, record.title, h, href)
            : linkSections(
                record.title,
                record.savedAt,
                toLinksMessage(
                  Links.Message.RequestedCopyUrl({ url: record.title }),
                ),
                h,
              ),
        related,
      }
    : {
        status: h.p
          .attr("role", "status")
          .children([
            failed
              ? `Could not load this ${kind}.`
              : index
                ? `This ${kind} is unavailable.`
                : `Loading ${kind}…`,
          ]),
      };
  return { controls, feedback, body };
};

export const tagLinkDetailPane = <ParentMessage>(
  {
    navigation,
    ...inputs
  }: TagLinkInputs<ParentMessage> & {
    navigation?: () => readonly Html[];
  },
  h: HtmlBuilder<ParentMessage | { readonly _tag: "FocusUpdated" }>,
) => {
  const { controls, feedback, body } = tagLinkParts(inputs, h);
  return itemDetail(
    {
      kind: inputs.kind,
      id: inputs.id,
      header: screenHeader(
        { pane: "detail", navigation: navigation?.(), controls, feedback },
        h,
      ),
      body,
    },
    h,
  );
};

export const tagLinkDetail = <ParentMessage>(
  {
    screenSwitcher,
    ...inputs
  }: TagLinkInputs<ParentMessage> & ScreenSwitcherInputs,
  h: HtmlBuilder<ParentMessage | { readonly _tag: "FocusUpdated" }>,
) => {
  const { controls, feedback, body } = tagLinkParts(inputs, h);
  const back =
    inputs.kind === "tag"
      ? { href: searchPath, label: "Back to Search" }
      : { href: linksPage, label: "Back to Links" };
  return workspace(
    {
      className: "tag-link-workspace",
      layout: "stacked",
      header: screenHeader(
        {
          screenSwitcher,
          navigation: [screenHeaderBack(back, h)],
          controls,
          feedback,
        },
        h,
      ),
      hasSelection: true,
      list: null,
      detail: itemDetail({ id: inputs.id, kind: inputs.kind, body }, h),
    },
    h,
  );
};
