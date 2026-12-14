import { Link } from "@orumai/core/links";
import {
  alert,
  button,
  buttonClassName,
  collection,
  detailHeader,
  detailProperties,
  detailSection,
  outlineIcon,
} from "@orumai/ui";
import { Schema } from "effect";
import type { HtmlBuilder } from "foldkit/html";
import {
  itemDetail,
  type ItemDetailInputs,
  itemIcons,
  itemKey,
  itemLabels,
  itemRow,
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

const tagSections = <Message>(
  index: ItemIndex,
  id: string,
  name: string,
  h: HtmlBuilder<Message>,
) => {
  const rows = queryItemIndex(index, { tagIds: [id], sort: "title" });
  return [
    detailHeader(
      {
        title: name,
        actions: [
          h.a(
            [
              h.Href(settingsSectionPath("tags")),
              h.DataAttribute("slot", "button"),
              h.Class(buttonClassName({ variant: "quiet", size: "sm" })),
            ],
            ["Manage tags"],
          ),
        ],
      },
      h,
    ),
    detailSection(
      {
        title: "Tagged items",
        count: rows.length,
        content: [
          collection(
            {
              layout: "list",
              rows,
              // One item can also have a separate row in Related.
              key: (row) => `tagged-${itemKey(row)}`,
              row: (row) => itemRow(row, h),
              empty: h.p([h.Class("tag-empty")], ["No items have this tag."]),
            },
            h,
          ),
        ],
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
        h.a(
          [
            h.Href(url),
            h.Target("_blank"),
            h.Rel("noopener noreferrer"),
            h.DataAttribute("slot", "button"),
            h.Class(buttonClassName({ variant: "outline", size: "sm" })),
          ],
          [outlineIcon(h, Links.openLinkIconPaths), "Open link"],
        ),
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

export const tagLinkDetail = <ParentMessage>(
  {
    kind,
    id,
    index,
    failed,
    related,
    screenSwitcher,
    toLinksMessage,
  }: ItemDetailInputs &
    ScreenSwitcherInputs & {
      kind: "tag" | "link";
      id: string;
      index: ItemIndex | null;
      failed: boolean;
      toLinksMessage: (message: Links.Message) => NoInfer<ParentMessage>;
    },
  h: HtmlBuilder<ParentMessage | { readonly _tag: "FocusUpdated" }>,
) => {
  const record = index?.items.find(
    (item) => item.id === id && item.kind === kind,
  );
  const available =
    index && record && (kind === "tag" || isSavedUrl(record.title));
  const back =
    kind === "tag"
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
          controls: [
            h.span(
              [h.Class("tag-link-label")],
              [outlineIcon(h, itemIcons[kind]), itemLabels[kind]],
            ),
          ],
          feedback: [
            alert(
              {
                message:
                  failed && available
                    ? `Could not refresh this ${kind}.`
                    : null,
                severity: "error",
                announcement: "status",
              },
              h,
            ),
          ],
        },
        h,
      ),
      hasSelection: true,
      list: h.empty,
      detail: itemDetail(
        {
          id,
          kind,
          body: available
            ? {
                sections:
                  kind === "tag"
                    ? tagSections(index, id, record.title, h)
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
                status: h.p(
                  [h.Role("status")],
                  [
                    failed
                      ? `Could not load this ${kind}.`
                      : index
                        ? `This ${kind} is unavailable.`
                        : `Loading ${kind}…`,
                  ],
                ),
              },
        },
        h,
      ),
    },
    h,
  );
};
