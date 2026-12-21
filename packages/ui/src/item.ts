import { Html as BrowserHtml } from "effect/ui/html";
import {
  type Attributes,
  attributeList,
  applyAttributes,
  attribute,
  key,
  listen,
} from "./view-attributes.ts";
import * as stylex from "@stylexjs/stylex";
import type { View } from "effect/ui";
import { controls, listRows } from "./tokens.stylex.ts";

type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const styles = stylex.create({
  group: {
    display: "grid",
    gap: listRows.gap,
    listStyle: "none",
    marginBlock: "1rem 0",
    padding: 0,
  },
  item: {
    position: "relative",
    borderRadius: controls.radius,
    backgroundColor: {
      default: null,
      ':is([data-variant="outline"])': controls.card,
      "@media (hover: hover)": {
        ':has([data-slot="item-link"]:hover, > [data-slot="item-header"] > [data-item-disclosure]:hover)':
          controls.hover,
      },
    },
  },
  outline: { boxShadow: `inset 0 0 0 1px ${controls.border}` },
  row: {
    display: "flex",
    alignItems: "center",
    boxSizing: "border-box",
    minBlockSize: { default: null, "@media (pointer: coarse)": "2.75rem" },
    gap: "0.75rem",
    paddingBlock: listRows.paddingBlock,
    paddingInline: listRows.paddingInline,
  },
  panel: { paddingBlockEnd: "0.625rem", paddingInline: listRows.paddingInline },
  link: {
    display: "flex",
    alignItems: "center",
    gap: "0.75rem",
    flex: 1,
    minInlineSize: 0,
    textDecoration: "none",
    // Extend the native link across the row while the action sits above it.
    content: { default: null, "::after": '""' },
    position: { default: null, "::after": "absolute" },
    inset: { default: null, "::after": 0 },
    borderRadius: { default: null, "::after": controls.radius },
    outline: {
      default: null,
      ":focus-visible": "none",
      ":focus-visible::after": `2px solid ${controls.focus}`,
    },
    outlineOffset: { default: null, ":focus-visible::after": 3 },
  },
  body: {
    display: "flex",
    alignItems: "center",
    gap: "0.75rem",
    flex: 1,
    minInlineSize: 0,
  },
  media: { flexShrink: 0 },
  twoLineBody: { alignItems: "start" },
  twoLineMedia: {
    display: "flex",
    alignItems: "center",
    blockSize: "1.25rem",
  },
  linkButton: {
    borderStyle: "none",
    padding: 0,
    backgroundColor: "transparent",
    color: controls.foreground,
    fontFamily: "inherit",
    textAlign: "start",
    cursor: "pointer",
  },
  content: {
    display: "grid",
    flex: 1,
    minInlineSize: 0,
    gap: "0.25rem",
  },
  twoLineContent: {
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: 0,
  },
  title: {
    fontSize: "0.9375rem",
    fontWeight: 500,
    overflowWrap: "anywhere",
  },
  description: {
    color: controls.mutedForeground,
    fontSize: "0.8125rem",
  },
  truncate: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  twoLineTitle: { lineHeight: "1.25rem" },
  twoLineDescription: { lineHeight: "1.125rem" },
  actions: {
    position: "relative",
    zIndex: 1,
    display: "flex",
    alignItems: "center",
    flexShrink: 0,
  },
  trailing: {
    display: "flex",
    alignItems: "center",
    flexShrink: 0,
    gap: "0.25rem",
  },
  summary: {
    display: "flex",
    alignItems: "center",
    gap: "0.625rem",
    flex: 1,
    minInlineSize: 0,
    minBlockSize: "2rem",
    color: controls.mutedForeground,
    fontSize: "0.8125rem",
  },
  disclosure: {
    borderStyle: "none",
    padding: 0,
    backgroundColor: "transparent",
    fontFamily: "inherit",
    textAlign: "start",
    borderRadius: controls.radius,
    cursor: "pointer",
    outline: { ":focus-visible": `2px solid ${controls.focus}` },
    outlineOffset: { ":focus-visible": 2 },
  },
});

export const itemClassName = (variant: ItemVariant = "default") =>
  stylex.props(styles.item, styles.row, variant === "outline" && styles.outline)
    .className ?? "";

export const itemClassNames = {
  group: stylex.props(styles.group).className ?? "",
  button: stylex.props(styles.link, styles.linkButton).className ?? "",
  media: stylex.props(styles.media).className ?? "",
  body: stylex.props(styles.body).className ?? "",
  content: stylex.props(styles.content).className ?? "",
  title: stylex.props(styles.title).className ?? "",
  description: stylex.props(styles.description).className ?? "",
  actions: stylex.props(styles.actions).className ?? "",
};

export const itemGroup = <Message>(
  children: View.Children<NoInfer<Message>, never>,
  h: HtmlBuilder<Message>,
): Html =>
  h.ul
    .attr("role", "list")
    .attr("data-slot", "item-group")
    .class(itemClassNames.group)
    .children([...children]);

type ItemVariant = "default" | "outline";

export type ItemProps<Message> = Readonly<{
  key: string;
  href?: string;
  // Keep interactive media and descriptions outside the stretched row link.
  linkTitleOnly?: boolean;
  variant?: ItemVariant;
  layout?: "two-line";
  target?: "_blank";
  media?: View.Input<NoInfer<Message>>;
  title: string;
  description?: View.Input<NoInfer<Message>>;
  action?: View.Input<NoInfer<Message>>;
  attributes?: Attributes<Message>;
  linkAttributes?: Attributes<Message>;
}>;

export const item = <Message>(
  props: ItemProps<Message>,
  h: HtmlBuilder<Message>,
): Html => {
  const descriptionId = `item-description-${props.key}`;
  const { variant = "default" } = props;
  const twoLine = props.layout === "two-line";
  const link = (children: Html[]) =>
    applyAttributes(h.a, [
      attribute("data-slot", "item-link"),
      attribute(
        "class",
        stylex.props(styles.link, twoLine && styles.twoLineBody).className ??
          "",
      ),
      attribute("href", props.href!),
      attribute("aria-label", props.title),
      ...(props.description
        ? [attribute("aria-describedby", descriptionId)]
        : []),
      ...attributeList(props.linkAttributes),
      ...(props.target
        ? [
            attribute("target", props.target),
            attribute("rel", "noopener noreferrer"),
          ]
        : []),
    ]).children(children);
  const title = h.div
    .attr("data-slot", "item-title")
    .class(
      stylex.props(
        styles.title,
        twoLine && styles.truncate,
        twoLine && styles.twoLineTitle,
      ).className ?? "",
    )
    .children([props.title]);
  const content = [
    ...(props.media
      ? [
          h.div
            .attr("data-slot", "item-media")
            .class(
              stylex.props(styles.media, twoLine && styles.twoLineMedia)
                .className ?? "",
            )
            .children(props.media),
        ]
      : []),
    h.div
      .attr("data-slot", "item-content")
      .class(
        stylex.props(styles.content, twoLine && styles.twoLineContent)
          .className ?? "",
      )
      .children([
        props.href && props.linkTitleOnly ? link([title]) : title,
        ...(props.description
          ? [
              h.div
                .attr("id", descriptionId)
                .attr("data-slot", "item-description")
                .class(
                  stylex.props(
                    styles.description,
                    twoLine && styles.truncate,
                    twoLine && styles.twoLineDescription,
                  ).className ?? "",
                )
                .children(props.description),
            ]
          : []),
      ]),
  ];
  const body =
    props.href && !props.linkTitleOnly
      ? link(content)
      : h.div
          .attr("data-slot", "item-body")
          .class(
            stylex.props(styles.body, twoLine && styles.twoLineBody)
              .className ?? "",
          )
          .children(content);
  return applyAttributes(h.li, [
    key(props.key),
    attribute("data-slot", "item"),
    attribute("data-variant", variant),
    ...(props.layout ? [attribute("data-layout", props.layout)] : []),
    attribute("class", itemClassName(variant)),
    ...attributeList(props.attributes),
  ]).children([
    body,
    ...(props.action
      ? [
          h.div
            .attr("data-slot", "item-actions")
            .class(itemClassNames.actions)
            .children(props.action),
        ]
      : []),
  ]);
};

// An Item with an independent avatar/action slot and an expandable body.
export const itemDisclosure = <Message>(
  props: {
    key: string;
    variant?: ItemVariant;
    media: View.Input<NoInfer<Message>>;
    summary: View.Input<NoInfer<Message>>;
    trailing?: View.Input<NoInfer<Message>>;
    toggle?: {
      label: string;
      onClick: Message;
      attributes?: Attributes<Message>;
    };
    panel?: View.Input<NoInfer<Message>>;
  },
  h: HtmlBuilder<Message>,
): Html => {
  const panelId = `item-panel-${props.key}`;
  const { toggle, panel, variant = "default" } = props;
  return h.li
    .key(props.key)
    .attr("data-slot", "item")
    .attr("data-variant", variant)
    .class(
      stylex.props(styles.item, variant === "outline" && styles.outline)
        .className ?? "",
    )
    .children([
      h.div
        .attr("data-slot", "item-header")
        .class(stylex.props(styles.row).className ?? "")
        .children([
          h.div
            .attr("data-slot", "item-media")
            .class(stylex.props(styles.media).className ?? "")
            .children(props.media),
          toggle
            ? applyAttributes(h.button, [
                attribute("type", "button"),
                attribute("data-slot", "button"),
                attribute("data-item-disclosure", ""),
                attribute(
                  "class",
                  stylex.props(styles.summary, styles.disclosure).className ??
                    "",
                ),
                attribute("aria-label", toggle.label),
                attribute("aria-expanded", panel !== undefined),
                ...(panel ? [attribute("aria-controls", panelId)] : []),
                listen("click", toggle.onClick),
                ...attributeList(toggle.attributes),
              ]).children(props.summary)
            : h.div
                .class(stylex.props(styles.summary).className ?? "")
                .children(props.summary),
          ...(props.trailing
            ? [
                h.div
                  .attr("data-slot", "item-actions")
                  .class(stylex.props(styles.trailing).className ?? "")
                  .children(props.trailing),
              ]
            : []),
        ]),
      ...(panel
        ? [
            h.section
              .attr("id", panelId)
              .attr("data-slot", "item-panel")
              .class(stylex.props(styles.panel).className ?? "")
              .children(panel),
          ]
        : []),
    ]);
};
