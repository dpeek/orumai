import { Html as BrowserHtml } from "effect/ui/html";
import {
  type Attribute,
  applyAttributes,
  attribute,
} from "./view-attributes.ts";
import * as stylex from "@stylexjs/stylex";
import type { View } from "effect/ui";
import { Html as EffectHtml } from "effect/ui/html";
import { Collapsible, CollapsibleEvents } from "effect/ui/kit";
import { buttonClassName } from "./button.ts";
import { focusRingStyles } from "./focus-ring.ts";
import { outlineIcon } from "./icons.ts";
import { sidebarRowMarker } from "./navigation.stylex.ts";
import { controls, listRows } from "./tokens.stylex.ts";
import { viewSwitchButton, viewSwitchGroupClassName } from "./view-switch.ts";

type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const styles = stylex.create({
  menuReset: {
    listStyle: "none",
    margin: 0,
    padding: 0,
  },
  menu: { display: "grid", gap: listRows.gap },
  tabs: {
    display: "inline-flex",
    gap: "0.125rem",
    maxInlineSize: "100%",
    borderRadius: controls.radius,
    padding: 3,
    backgroundColor: controls.hover,
  },
  link: {
    display: "flex",
    alignItems: "center",
    gap: "0.5rem",
    borderRadius: controls.radius,
    color: controls.mutedForeground,
    textDecoration: "none",
    fontSize: "0.875rem",
    fontWeight: 500,
  },
  rowHover: {
    backgroundColor: {
      default: "transparent",
      "@media (hover: hover)": { ":hover": controls.hover },
    },
  },
  sidebarLink: {
    justifyContent: "space-between",
    minInlineSize: 0,
    boxSizing: "border-box",
    minBlockSize: { default: "1.75rem", "@media (pointer: coarse)": "2.75rem" },
    paddingBlock: listRows.paddingBlock,
    paddingInline: listRows.paddingInline,
    lineHeight: "1.25rem",
    fontWeight: 400,
    color: controls.foreground,
  },
  sidebarSelected: {
    backgroundColor: {
      default: controls.selected,
      "@media (hover: hover)": { ":hover": controls.selected },
    },
    fontWeight: 500,
  },
  sidebarButton: {
    inlineSize: "100%",
    borderStyle: "none",
    fontFamily: "inherit",
    textAlign: "start",
    cursor: "pointer",
  },
  sidebarLabel: {
    display: "flex",
    alignItems: "center",
    minInlineSize: 0,
    gap: "0.5rem",
  },
  sidebarLabelText: { display: "grid", minInlineSize: 0 },
  sidebarSubtitle: {
    color: controls.mutedForeground,
    fontSize: "0.75rem",
    fontWeight: 400,
    lineHeight: "1rem",
  },
  sidebarIcon: {
    display: "grid",
    placeItems: "center",
    flex: "none",
    inlineSize: "1rem",
    blockSize: "1rem",
  },
  groupHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "0.5rem",
    minBlockSize: "1.75rem",
    marginBlockEnd: listRows.gap,
    paddingInlineStart: listRows.paddingInline,
  },
  groupLabel: {
    margin: 0,
    color: controls.mutedForeground,
    fontSize: "0.75rem",
    fontWeight: 500,
    lineHeight: "1rem",
  },
  disclosure: {
    minBlockSize: { default: "1.75rem", "@media (pointer: coarse)": "2.75rem" },
    marginBlockEnd: 0,
    paddingInlineEnd: listRows.paddingInline,
    justifyContent: "start",
    borderRadius: controls.radius,
  },
  disclosureHeading: { margin: 0 },
  disclosureHeader: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "center",
    gap: listRows.gap,
  },
  rowWithAction: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    gap: listRows.gap,
    borderRadius: controls.radius,
    fontWeight: 400,
  },
  rowActionLink: {
    fontWeight: "inherit",
  },
  rowAction: {
    alignSelf: "center",
    marginInlineEnd: "0.25rem",
  },
  revealRowAction: {
    opacity: {
      "@media (hover: hover) and (not (any-pointer: coarse))": {
        [stylex.when.ancestor(
          ':not(:hover, :focus-within, :has([aria-expanded="true"]))',
          sidebarRowMarker,
        )]: 0,
      },
    },
  },
  iconLabel: { display: "inline-flex", alignItems: "center", gap: "0.5rem" },
  truncatableIconLabel: {
    display: "inline-grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    minInlineSize: 0,
  },
  truncatedLabel: {
    minInlineSize: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  tabLink: {
    minBlockSize: "2rem",
    paddingInline: "0.75rem",
  },
  tabSelected: {
    color: controls.foreground,
    backgroundColor: controls.surface,
    boxShadow: "0 1px 3px rgb(0 0 0 / 12%)",
  },
  pillBadgeGap: { gap: "0.375rem" },
  badge: {
    flexShrink: 0,
    display: "inline-grid",
    placeItems: "center",
    boxSizing: "border-box",
    minInlineSize: "1.125rem",
    minBlockSize: "1.125rem",
    paddingInline: "0.3rem",
    borderRadius: "9999px",
    backgroundColor: controls.primary,
    color: controls.onPrimary,
    fontSize: "0.6875rem",
    fontWeight: 700,
    fontVariantNumeric: "tabular-nums",
  },
});

type Destination<Message> = Readonly<{
  href: string;
  label: string;
  icon?: View.Input<NoInfer<Message>>;
  current?: boolean;
  unread?: number;
}>;

export const sidebarClassNames = {
  list: stylex.props(styles.menuReset, styles.menu).className ?? "",
  label: stylex.props(styles.sidebarLabel).className ?? "",
  text: stylex.props(styles.truncatedLabel).className ?? "",
  icon: stylex.props(styles.sidebarIcon).className ?? "",
  groupHeader: stylex.props(styles.groupHeader).className ?? "",
  groupLabel: stylex.props(styles.groupLabel).className ?? "",
};

export const sidebarLabel = <Message>(
  props: { label: string; icon?: View.Input<NoInfer<Message>>; subtitle?: string },
  h: HtmlBuilder<Message>,
) => {
  const label = h.span
    .class(sidebarClassNames.text)
    .attr("title", props.label)
    .children([props.label]);
  return h.span.class(sidebarClassNames.label).children([
    ...(props.icon
      ? [h.span.class(sidebarClassNames.icon).attr("aria-hidden", `${true}`).children(props.icon)]
      : []),
    props.subtitle
      ? h.span
          .class(stylex.props(styles.sidebarLabelText).className ?? "")
          .children([
            label,
            h.span
              .class(
                stylex.props(styles.truncatedLabel, styles.sidebarSubtitle)
                  .className ?? "",
              )
              .attr("title", props.subtitle)
              .children([props.subtitle]),
          ])
      : label,
  ]);
};

export const sidebarGroup = <Message>(
  props: {
    label: string;
    content: View.Input<NoInfer<Message>>;
    action?: View.Input<NoInfer<Message>>;
    className?: string;
  },
  h: HtmlBuilder<Message>,
) =>
  applyAttributes(h.section, [
    attribute("aria-label", props.label),
    attribute("data-slot", "sidebar-group"),
    ...(props.className ? [attribute("class", props.className)] : []),
  ]).children(
    h.div
      .class(sidebarClassNames.groupHeader)
      .attr("data-slot", "sidebar-group-header")
      .children(h.h2.class(sidebarClassNames.groupLabel).children([props.label]), props.action),
    props.content,
  );

export const sidebarDisclosure = <Message>(
  {
    id,
    label,
    open,
    action,
    content,
    onToggle,
  }: {
    id: string;
    label: string;
    open: boolean;
    action?: View.Input<NoInfer<Message>>;
    content: View.Input<NoInfer<Message>>;
    onToggle: (
      open: boolean,
      reason: typeof CollapsibleEvents.cases.Toggled.Type.reason,
    ) => Message;
  },
  h: EffectHtml.H<Message>,
) =>
  Collapsible(h, {
    key: id,
    props: { open, keepMounted: true },
    onEmit: {
      Toggled: ({ open, reason }) => onToggle(open, reason),
      Settled: () => undefined,
    },
    view: (parts) => {
      const heading = h.h2
        .class(stylex.props(styles.disclosureHeading).className ?? "")
        .children(
          parts
            .trigger(
              h.button
                .attr("data-slot", "sidebar-group-header")
                .class(
                  stylex.props(
                    styles.groupHeader,
                    styles.groupLabel,
                    styles.sidebarButton,
                    styles.rowHover,
                    styles.disclosure,
                    focusRingStyles.inset,
                  ).className ?? "",
                ),
            )
            .children(label, outlineIcon(h, [open ? "m6 9 6 6 6-6" : "m9 6 6 6-6 6"], 12)),
        );
      return parts
        .root(
          h.section.attrs({
            "aria-label": label,
            "data-slot": "sidebar-group",
          }),
        )
        .children(
          h.div
            .class(stylex.props(styles.disclosureHeader).className ?? "")
            .children(heading, action),
          parts.panel(h.div)?.children(content),
        );
    },
  });

export const sidebarItemClassName = (current: boolean, asButton = false) =>
  stylex.props(
    styles.link,
    focusRingStyles.inset,
    styles.rowHover,
    styles.sidebarLink,
    asButton && styles.sidebarButton,
    current && styles.sidebarSelected,
  ).className ?? "";

export const sidebarRow = <Message>(
  props: {
    href: string;
    label: string;
    subtitle?: string;
    icon?: View.Input<NoInfer<Message>>;
    iconPaths?: readonly string[];
    id?: string;
    current?: boolean | "true" | "page";
    linkAttributes?: ReadonlyArray<Attribute<Message>>;
    action?: View.Input<NoInfer<Message>>;
    keepActionVisible?: boolean;
  },
  h: HtmlBuilder<Message>,
) => {
  const link = applyAttributes(h.a, [
    ...(props.linkAttributes ?? []),
    ...(props.id ? [attribute("id", props.id)] : []),
    attribute("href", props.href),
    attribute("data-slot", "navigation-link"),
    ...(props.current ? [attribute("aria-current", props.current)] : []),
    attribute(
      "class",
      props.action
        ? (stylex.props(
            styles.link,
            focusRingStyles.inset,
            styles.sidebarLink,
            styles.rowActionLink,
          ).className ?? "")
        : sidebarItemClassName(Boolean(props.current)),
    ),
  ]).children([
    sidebarLabel(
      {
        ...props,
        icon: props.iconPaths ? outlineIcon(h, props.iconPaths) : props.icon,
      },
      h,
    ),
  ]);

  return props.action
    ? h.div
        .attr("data-slot", "sidebar-row")
        .class(
          stylex.props(
            sidebarRowMarker,
            styles.rowWithAction,
            styles.rowHover,
            Boolean(props.current) && styles.sidebarSelected,
          ).className ?? "",
        )
        .children([
          link,
          h.div
            .class(
              stylex.props(
                styles.rowAction,
                !props.keepActionVisible && styles.revealRowAction,
              ).className ?? "",
            )
            .children(props.action),
        ])
    : link;
};

export const unreadBadgeClassName = stylex.props(styles.badge).className ?? "";
export const unreadBadgeText = (count: number) =>
  count > 99 ? "99+" : String(count);

export const unreadBadge = <Message>(
  h: HtmlBuilder<Message>,
  count: number,
  label?: string,
): Html =>
  applyAttributes(h.span, [
    attribute("data-slot", "navigation-badge"),
    attribute("class", unreadBadgeClassName),
    ...(label
      ? [
          attribute("role", "img"),
          attribute("aria-label", label),
          attribute("title", label),
        ]
      : [attribute("aria-hidden", true)]),
  ]).children([unreadBadgeText(count)]);

// Crease's Sidebar menu and Tabs visuals for URL-driven destinations.
export const navigationLinks = <Message>(
  props: {
    label: string;
    destinations: readonly Destination<Message>[];
    variant: "sidebar" | "tabs" | "pills";
    truncateLabels?: boolean;
    additionalContent?: View.Input<NoInfer<Message>>;
  },
  h: HtmlBuilder<Message>,
) => {
  const sidebar = props.variant === "sidebar";
  const pills = props.variant === "pills";
  const labelClassName = stylex.props(
    styles.iconLabel,
    props.truncateLabels === true && styles.truncatableIconLabel,
  ).className;
  const renderLabel = (label: string) =>
    props.truncateLabels
      ? h.span
          .class(stylex.props(styles.truncatedLabel).className ?? "")
          .children([label])
      : label;
  return h.nav.attr("aria-label", props.label).children(
    h.ul
      .attr("role", "list")
      .class(
        sidebar
          ? sidebarClassNames.list
          : pills
            ? `${stylex.props(styles.menuReset).className ?? ""} ${viewSwitchGroupClassName}`
            : (stylex.props(styles.menuReset, styles.tabs).className ?? ""),
      )
      .children(
        props.destinations.map(({ href, label, icon, current, unread }) =>
          h.li
            .key(href)
            .children([
              applyAttributes(h.a, [
                attribute("href", href),
                attribute("data-slot", "navigation-link"),
                ...(current
                  ? [attribute("aria-current", sidebar ? "true" : "page")]
                  : []),
                ...(unread
                  ? [attribute("aria-label", `${label}, ${unread} unread`)]
                  : []),
                attribute(
                  "class",
                  sidebar
                    ? sidebarItemClassName(current === true)
                    : pills
                      ? `${buttonClassName(viewSwitchButton)} ${stylex.props(Boolean(unread) && styles.pillBadgeGap).className ?? ""}`.trim()
                      : (stylex.props(
                          styles.link,
                          focusRingStyles.inset,
                          styles.rowHover,
                          styles.tabLink,
                          current && styles.tabSelected,
                        ).className ?? ""),
                ),
              ]).children([
                sidebar
                  ? sidebarLabel({ label, icon }, h)
                  : icon
                    ? h.span.class(labelClassName ?? "").children(icon, renderLabel(label))
                    : renderLabel(label),
                ...(unread ? [unreadBadge(h, unread)] : []),
              ]),
            ]),
        ),
      ),
    props.additionalContent,
  );
};

export const sidebarLinks = <Message>(
  label: string,
  destinations: readonly Destination<Message>[],
  h: HtmlBuilder<Message>,
  additionalContent?: View.Input<NoInfer<Message>>,
) => navigationLinks({ label, destinations, variant: "sidebar", additionalContent }, h);

export const pillLinks = <Message>(
  label: string,
  destinations: readonly Destination<Message>[],
  h: HtmlBuilder<Message>,
) => navigationLinks({ label, destinations, variant: "pills" }, h);
