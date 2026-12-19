import * as stylex from "@stylexjs/stylex";
import { Effect, Layer, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { BrowserHost, Html as EffectHtml } from "effect/ui/html";
import { Combobox } from "effect/ui/kit";
import { CustomElement } from "foldkit";
import type { Html, HtmlBuilder } from "foldkit/html";
import { buttonClassName } from "./button.ts";
import { focusRingStyles } from "./focus-ring.ts";
import { plusIconPaths, searchIconPaths } from "./icons.ts";
import { popupListStyles, popupSearchStyles } from "./popup-list.ts";
import {
  popupEntranceClassName,
  popupSurfaceClassName,
} from "./popup-surface.ts";
import { controls } from "./tokens.stylex.ts";

const styles = stylex.create({
  positioner: {
    padding: 0,
    borderStyle: "none",
    backgroundColor: "transparent",
    overflow: "visible",
  },
  popup: {
    boxSizing: "border-box",
    minInlineSize: "min(11rem, calc(100vw - 1rem))",
    maxInlineSize: "min(var(--available-width, 100vw), calc(100vw - 1rem))",
    maxBlockSize: "min(20rem, var(--available-height, 100dvh))",
    inlineSize: "max-content",
    overflowY: "auto",
    fontWeight: 400,
    textAlign: "start",
  },
  item: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) 1rem",
    alignItems: "center",
    gap: "0.5rem",
    backgroundColor: { ":is([data-highlighted])": controls.hover },
    userSelect: "none",
  },
  action: {
    color: controls.destructive,
    backgroundColor: {
      ":is([data-highlighted])": `color-mix(in srgb, ${controls.destructive} 12%, transparent)`,
    },
  },
  disabled: { opacity: 0.5, cursor: "default" },
  itemText: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  groupHeading: {
    position: "sticky",
    insetBlockStart: "-0.25rem",
    zIndex: 1,
    backgroundColor: controls.popover,
    lineHeight: "1rem",
    userSelect: "none",
  },
  // Leave space for the section heading when arrowing up a long list.
  groupedItem: { scrollMarginBlockStart: "1.5rem" },
  indicator: { display: "inline-flex" },
  message: {
    padding: "0.375rem 0.5rem",
    color: controls.mutedForeground,
    fontSize: "0.75rem",
  },
  trigger: {
    maxInlineSize: "100%",
    backgroundColor: { ":is([data-popup-open])": controls.hover },
  },
  triggerText: {
    minInlineSize: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  triggerValue: {
    display: "inline-flex",
    minInlineSize: 0,
    alignItems: "center",
    gap: "0.375rem",
  },
  summaryName: { maxInlineSize: "10ch" },
  suffix: { flexShrink: 0 },
  icon: { flexShrink: 0 },
});

const Item = Schema.Struct({
  value: Schema.String,
  label: Schema.String,
  group: Schema.optionalKey(Schema.String),
  disabled: Schema.optionalKey(Schema.Boolean),
  action: Schema.optionalKey(Schema.Literals(["create", "clear"])),
});
export const ComboboxConfig = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  triggerLabel: Schema.String,
  triggerText: Schema.String,
  triggerSuffix: Schema.optionalKey(Schema.String),
  triggerIconPaths: Schema.Array(Schema.String),
  triggerClassName: Schema.optionalKey(Schema.String),
  triggerTextClassName: Schema.optionalKey(Schema.String),
  compact: Schema.optionalKey(Schema.Boolean),
  searchLabel: Schema.String,
  emptyMessage: Schema.String,
  feedback: Schema.NullOr(Schema.String),
  open: Schema.Boolean,
  items: Schema.Array(Item),
  groups: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
  ),
  selected: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
  filter: Schema.optionalKey(Schema.Literals(["contains", "none"])),
  disabled: Schema.Boolean,
});
const Events = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  Queried: { query: Schema.String },
  Picked: { value: Schema.String },
});
const Model = Schema.Struct({ query: Schema.String });

const element = CustomElement.define({
  tag: "orumai-combobox",
  properties: { config: ComboboxConfig },
  events: {
    opened: Events.cases.Opened,
    closed: Events.cases.Closed,
    queried: Events.cases.Queried,
    picked: Events.cases.Picked,
  },
});

export const Select = EffectHtml.component({
  name: "OrumaiCombobox",
  props: Schema.Struct(element.properties),
  model: Model,
  message: Events,
  events: Events,
}).make({
  init: () => ({ query: "" }),
  update: {
    Opened: ($, event) => $.evolve({ query: "" }).emit(event),
    Closed: ($, event) => $.emit(event),
    // Update the input before the app returns the filtered options.
    Queried: ($, event) => $.evolve({ query: event.query }).emit(event),
    Picked: ($, event) => $.emit(event),
  },
  view: (h, model) => {
    const config = h.props.config;
    const { selected } = config;
    const icon = (paths: readonly string[], size = "16") =>
      h.svg
        .class(stylex.props(styles.icon).className ?? "")
        .attrs({
          "aria-hidden": "true",
          viewBox: "0 0 24 24",
          width: size,
          height: size,
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "2",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        })
        .children(...paths.map((path) => h.path.attr("d", path)));
    const message = (text: string) =>
      h.div.class(stylex.props(styles.message).className ?? "").children(text);
    const rows = new Map(config.items.map((item) => [item.value, item]));
    return Combobox(h, {
      key: config.id,
      props: {
        id: `${config.id}-button`,
        inputInPopup: true,
        multiple: typeof selected !== "string",
        open: config.open,
        inputValue: config.open ? model.query : "",
        value: selected,
        items: config.items,
        filter: config.filter ?? "none",
        autoHighlight: true,
        disabled: config.disabled,
        align: "start",
        sideOffset: 4,
      },
      onEmit: {
        RequestedOpen: () => Events.Opened(),
        // Enter can release in the input after opening the popup from the trigger.
        RequestedClose: ({ reason }) =>
          reason === "none" ? undefined : Events.Closed(),
        RequestedInputValue: ({ inputValue, reason }) =>
          reason === "input-change"
            ? Events.Queried({ query: inputValue })
            : undefined,
        Picked: ({ value, reason }) => {
          if (typeof selected === "string")
            return typeof value === "string"
              ? Events.Picked({ value })
              : undefined;
          if (reason !== "item-press" || !Array.isArray(value))
            return undefined;
          const changed =
            value.find((item) => !selected.includes(item)) ??
            selected.find((item) => !value.includes(item));
          return changed === undefined
            ? undefined
            : Events.Picked({ value: changed });
        },
        Highlighted: () => undefined,
        Settled: () => undefined,
      },
      view: (parts) =>
        h.div.children(
          parts
            .trigger(
              h.button
                .class(
                  [
                    buttonClassName({
                      variant: config.compact ? "quiet" : "ghost",
                      size: "sm",
                    }),
                    stylex.props(styles.trigger).className,
                    config.triggerClassName,
                  ]
                    .filter(Boolean)
                    .join(" "),
                )
                .attrs({
                  "aria-label": config.triggerLabel,
                  title: config.triggerLabel,
                  "data-slot": "button",
                }),
            )
            .children(
              config.triggerIconPaths.length > 0 &&
                icon(config.triggerIconPaths),
              parts
                .value(
                  h.span.class(
                    [
                      stylex.props(styles.triggerValue).className,
                      config.triggerTextClassName,
                    ]
                      .filter(Boolean)
                      .join(" "),
                  ),
                )
                .children(
                  h.span
                    .class(
                      stylex.props(
                        styles.triggerText,
                        config.triggerSuffix !== undefined &&
                          styles.summaryName,
                      ).className ?? "",
                    )
                    .children(config.triggerText),
                  config.triggerSuffix &&
                    h.span
                      .class(stylex.props(styles.suffix).className ?? "")
                      .children(config.triggerSuffix),
                ),
              !config.compact && icon(["m6 9 6 6 6-6"], "12"),
            ),
          parts
            .positioner(
              h.div.class(stylex.props(styles.positioner).className ?? ""),
            )
            .children(
              parts
                .popup(
                  h.div
                    .class(
                      `${popupSurfaceClassName} ${popupEntranceClassName} ${stylex.props(styles.popup, popupListStyles.inset, focusRingStyles.inset).className ?? ""}`,
                    )
                    .attrs({
                      "aria-label": config.label,
                      "data-slot": "combobox-content",
                    }),
                )
                .children(
                  h.div
                    .class(
                      stylex.props(popupSearchStyles.search).className ?? "",
                    )
                    .children(
                      icon(searchIconPaths).class(
                        stylex.props(styles.icon, popupSearchStyles.searchIcon)
                          .className ?? "",
                      ),
                      h.span
                        .class(
                          stylex.props(popupSearchStyles.searchMeasure)
                            .className ?? "",
                        )
                        .attr("aria-hidden", "true")
                        .children(config.searchLabel),
                      parts.input(
                        h.input
                          .class(
                            stylex.props(popupSearchStyles.searchInput)
                              .className ?? "",
                          )
                          .attrs({
                            "aria-label": config.searchLabel,
                            "data-slot": "dropdown-menu-search-input",
                            form: "",
                            placeholder: config.searchLabel,
                          }),
                      ),
                    ),
                  parts.list(h.div.attr("aria-label", config.label)).children(
                    ...parts.groups.flatMap(({ key, items }) => {
                      const options = items.map(
                        ({ value, label, disabled }) => {
                          const action = rows.get(value)?.action;
                          return parts
                            .item({
                              value,
                              element: h.div.class(
                                stylex.props(
                                  styles.item,
                                  popupListStyles.item,
                                  popupListStyles.touchItem,
                                  key !== undefined && styles.groupedItem,
                                  disabled && styles.disabled,
                                  action === "clear" && styles.action,
                                ).className ?? "",
                              ),
                            })
                            .children(
                              h.span
                                .class(
                                  stylex.props(styles.itemText).className ?? "",
                                )
                                .children(label),
                              action === "create"
                                ? icon(plusIconPaths)
                                : parts
                                    .itemIndicator({
                                      value,
                                      element: h.span.class(
                                        stylex.props(styles.indicator)
                                          .className ?? "",
                                      ),
                                    })
                                    ?.children(icon(["m5 12 4 4L19 6"])),
                            );
                        },
                      );
                      const group = config.groups?.find(({ id }) => id === key);
                      if (!group) return options;
                      return [
                        parts
                          .group({ group: group.id, element: h.div })
                          .key(group.id)
                          .children(
                            parts
                              .groupLabel({
                                group: group.id,
                                element: h.div
                                  .class(
                                    stylex.props(
                                      popupListStyles.heading,
                                      styles.groupHeading,
                                      styles.itemText,
                                    ).className ?? "",
                                  )
                                  .attr("title", group.label),
                              })
                              .children(group.label),
                            ...options,
                          ),
                      ];
                    }),
                  ),
                  parts
                    .empty(h.div)
                    .children(!config.feedback && message(config.emptyMessage)),
                  config.feedback &&
                    parts.status(h.div).children(message(config.feedback)),
                ),
            ),
        ),
    });
  },
});

export const registerCombobox = () => {
  if (customElements.get(element.tag)) return;
  BrowserHost.defineElement(element.tag, Select, {
    props: {
      config: {
        id: "",
        label: "",
        triggerLabel: "",
        triggerText: "",
        triggerIconPaths: [],
        searchLabel: "",
        emptyMessage: "",
        feedback: null,
        items: [],
        selected: [],
        open: false,
        disabled: false,
      },
    },
  }).pipe(Layer.launch, Effect.runFork);
};

export const combobox = <Message>(
  config: Omit<typeof ComboboxConfig.Type, "filter"> & {
    onOpenChange: (open: boolean) => Message;
    // Omit for local label matching. Supply matches and actions when handling queries.
    onQuery?: (query: string) => Message;
    onPick: (value: string) => Message;
  },
  h: HtmlBuilder<Message>,
): Html => {
  const view = element.withMessage(h);
  const { onOpenChange, onQuery, onPick, ...props } = config;
  return view([
    view.Config({ ...props, filter: onQuery ? "none" : "contains" }),
    view.OnOpened(() => onOpenChange(true)),
    view.OnClosed(() => onOpenChange(false)),
    ...(onQuery ? [view.OnQueried(({ query }) => onQuery(query))] : []),
    view.OnPicked(({ value }) => onPick(value)),
  ]);
};
