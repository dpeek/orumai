import { Html as BrowserHtml } from "effect/ui/html";
import {
  type Attribute,
  applyAttributes,
  attribute,
  key,
  listen,
} from "./view-attributes.ts";
import * as stylex from "@stylexjs/stylex";
import type { View } from "effect/ui";
import type { Html as EffectHtml } from "effect/ui/html";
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
  title: {
    fontSize: "0.9375rem",
    fontWeight: 500,
    overflowWrap: "anywhere",
  },
  description: {
    color: controls.mutedForeground,
    fontSize: "0.8125rem",
  },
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

export const effectItemGroup = <Message>(
  children: View.Children<NoInfer<Message>, never>,
  h: EffectHtml.H<Message>,
) =>
  h.ul
    .attrs({ role: "list", "data-slot": "item-group" })
    .class(itemClassNames.group)
    .children(...children);

export const effectItem = <Message>(
  {
    key,
    title,
    description,
    media,
    action,
    href,
    attributes,
    linkAttributes,
    variant = "default",
    linkTitleOnly = false,
  }: {
    key: string;
    title: string;
    description?: View.Input<NoInfer<Message>>;
    media?: View.Input<NoInfer<Message>>;
    action?: View.Input<NoInfer<Message>>;
    href?: string;
    attributes?: Readonly<Record<string, string | undefined>>;
    linkAttributes?: Readonly<Record<string, string | undefined>>;
    variant?: ItemVariant;
    linkTitleOnly?: boolean;
  },
  h: EffectHtml.H<Message>,
) => {
  const descriptionId = `item-description-${key}`;
  const link = h.a
    .attrs({
      href,
      "data-slot": "item-link",
      "aria-label": title,
      "aria-describedby": description ? descriptionId : undefined,
    })
    .attrs(linkAttributes ?? {})
    .class(stylex.props(styles.link).className ?? "");
  const heading = h.div
    .attr("data-slot", "item-title")
    .class(itemClassNames.title)
    .children(title);
  const body = [
    media &&
      h.div
        .attr("data-slot", "item-media")
        .class(itemClassNames.media)
        .children(media),
    h.div
      .attr("data-slot", "item-content")
      .class(itemClassNames.content)
      .children(
        href && linkTitleOnly ? link.children(heading) : heading,
        description &&
          h.div
            .attrs({ id: descriptionId, "data-slot": "item-description" })
            .class(itemClassNames.description)
            .children(description),
      ),
  ];
  return h.li
    .key(key)
    .attrs({ "data-slot": "item", "data-variant": variant })
    .attrs(attributes ?? {})
    .class(itemClassName(variant))
    .children(
      href && !linkTitleOnly
        ? link.children(...body)
        : h.div
            .attr("data-slot", "item-body")
            .class(itemClassNames.body)
            .children(...body),
      action &&
        h.div
          .attr("data-slot", "item-actions")
          .class(itemClassNames.actions)
          .children(action),
    );
};

export const effectItemDisclosure = <Message>(
  props: {
    key: string;
    media: View.Input<NoInfer<Message>>;
    summary: View.Input<NoInfer<Message>>;
    trailing: View.Input<NoInfer<Message>>;
    toggle?: {
      label: string;
      onPress: NoInfer<Message>;
      attributes?: Readonly<Record<string, string | undefined>>;
    };
    panel?: View.Input<NoInfer<Message>>;
  },
  h: EffectHtml.H<Message>,
) => {
  const { panel, toggle } = props;
  const panelId = `item-panel-${props.key}`;
  return h.li
    .key(props.key)
    .attrs({ "data-slot": "item", "data-variant": "outline" })
    .class(stylex.props(styles.item, styles.outline).className ?? "")
    .children(
      h.div
        .attr("data-slot", "item-header")
        .class(stylex.props(styles.row).className ?? "")
        .children(
          h.div
            .attr("data-slot", "item-media")
            .class(itemClassNames.media)
            .children(props.media),
          toggle
            ? h.button
                .attr("type", "button")
                .class(
                  stylex.props(styles.summary, styles.disclosure).className ??
                    "",
                )
                .attrs({
                  "data-slot": "button",
                  "data-item-disclosure": "",
                  "aria-label": toggle.label,
                  "aria-expanded": panel ? "true" : "false",
                  "aria-controls": panel ? panelId : undefined,
                  ...toggle.attributes,
                })
                .on("click", () => toggle.onPress)
                .children(props.summary)
            : h.div
                .class(stylex.props(styles.summary).className ?? "")
                .children(props.summary),
          h.div
            .attr("data-slot", "item-actions")
            .class(stylex.props(styles.trailing).className ?? "")
            .children(props.trailing),
        ),
      panel &&
        h.section
          .attrs({ id: panelId, "data-slot": "item-panel" })
          .class(stylex.props(styles.panel).className ?? "")
          .children(panel),
    );
};

export const itemGroup = <Message>(
  children: ReadonlyArray<Html>,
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
  target?: "_blank";
  media?: Html;
  title: string;
  description?: Html;
  action?: Html;
  attributes?: ReadonlyArray<Attribute<Message>>;
  linkAttributes?: ReadonlyArray<Attribute<Message>>;
}>;

export const item = <Message>(
  props: ItemProps<Message>,
  h: HtmlBuilder<Message>,
): Html => {
  const descriptionId = `item-description-${props.key}`;
  const { variant = "default" } = props;
  const link = (children: Html[]) =>
    applyAttributes(h.a, [
      attribute("data-slot", "item-link"),
      attribute("class", stylex.props(styles.link).className ?? ""),
      attribute("href", props.href!),
      attribute("aria-label", props.title),
      ...(props.description === undefined
        ? []
        : [attribute("aria-describedby", descriptionId)]),
      ...(props.linkAttributes ?? []),
      ...(props.target
        ? [
            attribute("target", props.target),
            attribute("rel", "noopener noreferrer"),
          ]
        : []),
    ]).children(children);
  const title = h.div
    .attr("data-slot", "item-title")
    .class(itemClassNames.title)
    .children([props.title]);
  const content = [
    ...(props.media
      ? [
          h.div
            .attr("data-slot", "item-media")
            .class(itemClassNames.media)
            .children([props.media]),
        ]
      : []),
    h.div
      .attr("data-slot", "item-content")
      .class(itemClassNames.content)
      .children([
        props.href && props.linkTitleOnly ? link([title]) : title,
        ...(props.description === undefined
          ? []
          : [
              h.div
                .attr("id", descriptionId)
                .attr("data-slot", "item-description")
                .class(itemClassNames.description)
                .children([props.description]),
            ]),
      ]),
  ];
  const body =
    props.href && !props.linkTitleOnly
      ? link(content)
      : h.div
          .attr("data-slot", "item-body")
          .class(itemClassNames.body)
          .children(content);
  return applyAttributes(h.li, [
    key(props.key),
    attribute("data-slot", "item"),
    attribute("data-variant", variant),
    attribute("class", itemClassName(variant)),
    ...(props.attributes ?? []),
  ]).children([
    body,
    ...(props.action
      ? [
          h.div
            .attr("data-slot", "item-actions")
            .class(itemClassNames.actions)
            .children([props.action]),
        ]
      : []),
  ]);
};

// An Item with an independent avatar/action slot and an expandable body.
export const itemDisclosure = <Message>(
  props: {
    key: string;
    variant?: ItemVariant;
    media: Html;
    summary: ReadonlyArray<Html>;
    trailing?: ReadonlyArray<Html>;
    toggle?: {
      label: string;
      onClick: Message;
      attributes?: ReadonlyArray<Attribute<Message>>;
    };
    panel?: Html;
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
            .children([props.media]),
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
                ...(toggle.attributes ?? []),
              ]).children([...props.summary])
            : h.div
                .class(stylex.props(styles.summary).className ?? "")
                .children([...props.summary]),
          ...(props.trailing?.length
            ? [
                h.div
                  .attr("data-slot", "item-actions")
                  .class(stylex.props(styles.trailing).className ?? "")
                  .children([...props.trailing]),
              ]
            : []),
        ]),
      ...(panel
        ? [
            h.section
              .attr("id", panelId)
              .attr("data-slot", "item-panel")
              .class(stylex.props(styles.panel).className ?? "")
              .children([panel]),
          ]
        : []),
    ]);
};
