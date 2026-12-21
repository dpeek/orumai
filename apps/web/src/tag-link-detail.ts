import { Html as BrowserHtml } from "effect/ui/html";
import { Link } from "@orumai/core/links";
import {
  alert,
  ToolbarAction,
  buttonClassName,
  detailHeader,
  detailProperties,
  outlineIcon,
} from "@orumai/ui";
import { Schema } from "effect";
import {
  detailProvenance,
  itemDetail,
  itemDetailNavigation,
  itemDetailToolbar,
  itemTitle,
  type DetailChrome,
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

export const savedLinkActions = <Message>(
  url: string,
  copyUrl: NoInfer<Message>,
  h: HtmlBuilder<Message>,
) => ({
  secondary: [
    ToolbarAction(
      {
        key: "copy-url",
        label: "Copy URL",
        iconPaths: Links.copyUrlIconPaths,
        onPress: copyUrl,
      },
      h,
    ),
  ],
  primary: ToolbarAction(
    {
      key: "open-link",
      label: "Open link",
      iconPaths: Links.openLinkIconPaths,
      variant: "primary",
      href: url,
      newTab: true,
    },
    h,
  ),
});

export const savedLinkUrl = Schema.is(Link.fields.url);

const linkSections = <Message>(
  url: string,
  savedAt: number | undefined,
  h: HtmlBuilder<Message>,
) => [
  itemTitle(new URL(url).hostname, h),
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
    index && record && (kind === "tag" || savedLinkUrl(record.title));
  const controls =
    kind === "tag"
      ? [
          h.span
            .class("tag-link-label")
            .children([outlineIcon(h, itemIcons[kind]), itemLabel(kind)]),
        ]
      : [];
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
            : linkSections(record.title, record.savedAt, h),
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
  const actions =
    kind === "link" && available
      ? savedLinkActions(
          record.title,
          toLinksMessage(Links.Message.RequestedCopyUrl({ url: record.title })),
          h,
        )
      : undefined;
  return { controls, feedback, body, actions };
};

export const tagLinkDetailPane = <ParentMessage>(
  {
    navigation,
    workspaceLabel,
    ...inputs
  }: TagLinkInputs<ParentMessage> & DetailChrome,
  h: HtmlBuilder<ParentMessage | { readonly _tag: "FocusUpdated" }>,
) => {
  const { controls, feedback, body, actions } = tagLinkParts(inputs, h);
  return itemDetail(
    {
      kind: inputs.kind,
      id: inputs.id,
      ...(inputs.kind === "link"
        ? {
            toolbar: itemDetailToolbar(
              "link",
              { navigation: navigation?.(), ...actions },
              h,
            ),
            feedback: h.div.children(feedback),
          }
        : {
            header: screenHeader(
              {
                pane: "detail",
                navigation: [navigation?.()],
                controls,
                feedback,
              },
              h,
            ),
          }),
      body:
        "sections" in body && body.sections
          ? {
              ...body,
              sections: [detailProvenance(workspaceLabel, h), ...body.sections],
            }
          : body,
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
  if (inputs.kind === "link")
    return workspace(
      {
        className: "tag-link-workspace",
        layout: "stacked",
        header: null,
        hasSelection: true,
        list: null,
        detail: tagLinkDetailPane(
          {
            ...inputs,
            navigation: () =>
              itemDetailNavigation(
                { href: linksPage, label: "Back to Links" },
                h,
              ),
          },
          h,
        ),
      },
      h,
    );
  const { controls, feedback, body } = tagLinkParts(inputs, h);
  const back = { href: searchPath, label: "Back to Search" };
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
