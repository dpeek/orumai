import * as stylex from "@stylexjs/stylex";
import { Effect, Layer, Schema } from "effect";
import { BrowserHost, Html as EffectHtml } from "effect/ui/html";
import { Checkbox, CheckboxEvents } from "effect/ui/kit";
import { CustomElement } from "foldkit";
import type { Html, HtmlBuilder } from "foldkit/html";
import { focusRingStyles } from "./focus-ring.ts";
import { controls, listRows } from "./tokens.stylex.ts";

const Accent = Schema.Struct({
  background: Schema.String,
  foreground: Schema.optional(Schema.String),
});

const checkboxElement = CustomElement.define({
  tag: "orumai-checkbox",
  properties: {
    controlId: Schema.String,
    label: Schema.String,
    checked: Schema.Boolean,
    disabled: Schema.Boolean,
    accent: Schema.NullOr(Accent),
    trailing: Schema.optionalKey(Schema.Boolean),
  },
  events: {
    toggled: Schema.TaggedStruct("Toggled", { checked: Schema.Boolean }),
  },
});

const styles = stylex.create({
  host: { display: "contents" },
  row: { display: "flex", alignItems: "start" },
  accentRow: { alignItems: "center", flex: 1, minWidth: 0 },
  trailingRow: {
    flexDirection: "row-reverse",
    alignItems: "center",
    gap: "0.5rem",
    paddingInline: listRows.paddingInline,
    borderRadius: controls.radius,
    backgroundColor: {
      "@media (hover: hover)": { ":hover": controls.hover },
    },
  },
  control: {
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    boxSizing: "border-box",
    inlineSize: "1rem",
    blockSize: "1rem",
    padding: 0,
    borderRadius: "0.25rem",
    cursor: "pointer",
    borderStyle: "none",
    backgroundColor: controls.checkboxFill,
    backgroundImage:
      "linear-gradient(to bottom, transparent, rgb(0 0 0 / 10%))",
    color: controls.checkboxMark,
    boxShadow: "0 1px 2px rgb(0 0 0 / 28%), 0 0 2px rgb(0 0 0 / 12%)",
    outline: {
      default: "none",
      "@media (forced-colors: active)": "1px solid ButtonText",
    },
  },
  accent: {
    backgroundColor: "var(--checkbox-accent)",
    color: "var(--checkbox-on-accent, var(--checkbox-mark))",
  },
  indicator: { display: "grid", placeItems: "center" },
  label: {
    paddingInlineStart: "0.5rem",
    fontSize: "0.875rem",
    fontWeight: 500,
    lineHeight: "1rem",
    userSelect: "none",
    cursor: "pointer",
  },
  accentLabel: {
    flex: 1,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    paddingBlock: "0.5rem",
    "@media (pointer: coarse)": { paddingBlock: "0.875rem" },
  },
  trailingLabel: {
    paddingInlineStart: 0,
    fontWeight: 400,
    minBlockSize: {
      default: "1.75rem",
      "@media (pointer: coarse)": "2.75rem",
    },
    boxSizing: "border-box",
    lineHeight: { default: "1.75rem", "@media (pointer: coarse)": "2.75rem" },
    paddingBlock: 0,
  },
  disabled: { opacity: 0.5, cursor: "default" },
});

const checkmark = { d: "m5 12 4 4L19 6", transform: "translate(0 1)" };

export const CheckboxComponent = EffectHtml.component({
  name: "OrumaiCheckbox",
  props: Schema.Struct({
    ...checkboxElement.properties,
    hideLabel: Schema.optionalKey(Schema.Boolean),
    readOnly: Schema.optionalKey(Schema.Boolean),
  }),
  model: Schema.Void,
  message: CheckboxEvents,
  events: CheckboxEvents,
}).make({
  init: () => undefined,
  update: { Toggled: ($, event) => $.emit(event) },
  view: (h) => {
    const {
      controlId,
      label,
      checked,
      disabled,
      accent,
      hideLabel,
      readOnly,
      trailing,
    } = h.props;
    return Checkbox(h, {
      props: { checked, disabled, readOnly },
      onEmit: { Toggled: (event) => event },
      view: (parts) =>
        h.div
          .attr("data-slot", "checkbox-field")
          .class(
            stylex.props(
              styles.row,
              accent && styles.accentRow,
              trailing && styles.trailingRow,
            ).className ?? "",
          )
          .style(
            accent === null
              ? {}
              : {
                  "--checkbox-accent": accent.background,
                  "--checkbox-on-accent": accent.foreground,
                },
          )
          .children(
            parts
              .root(
                h.button
                  .id(controlId)
                  .attr("data-slot", "checkbox")
                  .attr("aria-label", hideLabel ? label : undefined)
                  .class(
                    stylex.props(
                      styles.control,
                      focusRingStyles.control,
                      accent && styles.accent,
                      (disabled || readOnly) && styles.disabled,
                    ).className ?? "",
                  ),
              )
              .children(
                checked &&
                  parts
                    .indicator(
                      h.span
                        .attr("data-slot", "checkbox-indicator")
                        .class(
                          stylex.props(styles.indicator).className ?? "",
                        ),
                    )
                    .children(
                      h.svg
                        .attrs({
                          viewBox: "0 0 24 24",
                          width: "16",
                          height: "16",
                          fill: "none",
                          stroke: "currentColor",
                          "stroke-width": "2",
                          "stroke-linecap": "round",
                          "stroke-linejoin": "round",
                          "aria-hidden": "true",
                        })
                        .children(h.path.attrs(checkmark)),
                    ),
              ),
            !hideLabel &&
              h.label
                .attr("for", controlId)
                .attr("data-slot", "checkbox-label")
                .attr("title", accent || trailing ? label : undefined)
                .class(
                  stylex.props(
                    styles.label,
                    (accent || trailing) && styles.accentLabel,
                    trailing && styles.trailingLabel,
                    (disabled || readOnly) && styles.disabled,
                  ).className ?? "",
                )
                .children(label),
          ),
    });
  },
});

export const registerCheckbox = () => {
  if (customElements.get(checkboxElement.tag)) return;
  BrowserHost.defineElement(checkboxElement.tag, CheckboxComponent, {
    props: {
      controlId: "",
      label: "",
      checked: false,
      disabled: false,
      accent: null,
      trailing: false,
    },
  }).pipe(Layer.launch, Effect.runFork);
};

export const checkbox = <Message>(
  {
    id,
    label,
    checked,
    disabled = false,
    accent,
    trailing = false,
    onToggle,
  }: {
    id: string;
    label: string;
    checked: boolean;
    disabled?: boolean;
    accent?: typeof Accent.Type;
    trailing?: boolean;
    onToggle: (checked: boolean) => Message;
  },
  h: HtmlBuilder<Message>,
): Html => {
  const element = checkboxElement.withMessage(h);
  return element([
    h.Class(stylex.props(styles.host).className ?? ""),
    element.ControlId(id),
    element.Label(label),
    element.Checked(checked),
    element.Disabled(disabled),
    element.Accent(accent ?? null),
    element.Trailing(trailing),
    element.OnToggled(({ checked }) => onToggle(checked)),
  ]);
};
