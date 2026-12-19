import { Html as BrowserHtml } from "effect/ui/html";
import type { View } from "effect/ui";
import {
  type Attribute,
  type ChildAttribute,
  applyAttributes,
  attribute,
  property,
  booleanAttribute,
  listen,
} from "./view-attributes.ts";
import * as stylex from "@stylexjs/stylex";
import type { Html as EffectHtml } from "effect/ui/html";
import { createField, effectField, field } from "./field.ts";
import { controls } from "./tokens.stylex.ts";

type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const styles = stylex.create({
  wrapper: {
    position: "relative",
    inlineSize: "fit-content",
    maxInlineSize: "100%",
    opacity: { ":has(select:disabled)": 0.5 },
  },
  control: {
    appearance: "none",
    boxSizing: "border-box",
    inlineSize: "100%",
    minInlineSize: 0,
    minBlockSize: "2rem",
    paddingBlock: "0.375rem",
    paddingInlineStart: "0.625rem",
    paddingInlineEnd: "2rem",
    borderStyle: "solid",
    borderWidth: 1,
    borderRadius: controls.pillRadius,
    borderColor: {
      default: controls.border,
      ":focus-visible": controls.focus,
      '[aria-invalid="true"]': controls.destructive,
    },
    backgroundColor: "transparent",
    color: controls.foreground,
    fontFamily: "inherit",
    fontSize: { default: "1rem", "@media (min-width: 768px)": "0.875rem" },
    lineHeight: 1.25,
    outlineStyle: "none",
    textOverflow: "ellipsis",
    boxShadow: {
      default: "0 1px 2px rgb(0 0 0 / 5%)",
      ":focus-visible": `0 0 0 1px color-mix(in srgb, ${controls.focus} 35%, transparent)`,
      ':focus-visible[aria-invalid="true"]': `0 0 0 1px color-mix(in srgb, ${controls.destructive} 35%, transparent)`,
    },
  },
  ghost: {
    display: "block",
    minBlockSize: { default: "2rem", "@media (pointer: coarse)": "2.75rem" },
    paddingBlock: "0.25rem",
    borderColor: "transparent",
    backgroundColor: {
      default: "transparent",
      "@media (hover: hover)": { ":hover:not(:disabled)": controls.hover },
    },
    color: controls.mutedForeground,
    fontSize: "0.875rem",
    fontWeight: 600,
    lineHeight: "1.25rem",
    cursor: { default: "pointer", ":disabled": "default" },
    boxShadow: "none",
    outlineStyle: { default: "none", ":focus-visible": "solid" },
    outlineWidth: 2,
    outlineColor: controls.focus,
    outlineOffset: { ":focus-visible": 3 },
  },
  icon: {
    position: "absolute",
    insetBlockStart: "50%",
    insetInlineEnd: "0.75rem",
    inlineSize: "1rem",
    blockSize: "1rem",
    transform: "translateY(-50%)",
    color: controls.mutedForeground,
    opacity: 0.5,
    pointerEvents: "none",
  },
  option: { backgroundColor: "Canvas", color: "CanvasText" },
});

type NativeSelectProps = {
  label: string;
  options: readonly { value: string; label: string }[];
  value: string;
};

const wrapperClassName = stylex.props(styles.wrapper).className ?? "";
const controlClassName = stylex.props(styles.control).className ?? "";
const iconClassName = stylex.props(styles.icon).className ?? "";
const optionClassName = stylex.props(styles.option).className ?? "";
const chevronPath = "m6 9 6 6 6-6";

export const effectNativeSelect = <Message>(
  h: EffectHtml.H<Message>,
  {
    label,
    options,
    value,
    id,
    showLabel = true,
    disabled,
    required,
    onChange,
  }: NativeSelectProps & {
    id?: string;
    showLabel?: boolean;
    disabled?: boolean;
    required?: boolean;
    onChange: (value: string) => NoInfer<Message>;
  },
) => {
  const control = h.span
    .class(wrapperClassName)
    .attr("data-slot", "native-select-wrapper")
    .children(
      h.select
        .class(controlClassName)
        .attrs({
          id,
          "data-slot": "native-select",
          "aria-label": showLabel ? undefined : label,
          required: required ? "" : undefined,
        })
        .value(value)
        .disabled(disabled ?? false)
        .on("change", ({ value }) => onChange(value))
        .children(
          options.map(({ value, label }) =>
            h.option
              .key(value)
              .class(optionClassName)
              .attrs({ value, "data-slot": "native-select-option" })
              .children(label),
          ),
        ),
      h.svg
        .class(iconClassName)
        .attrs({
          "data-slot": "native-select-icon",
          viewBox: "0 0 24 24",
          "aria-hidden": "true",
        })
        .children(
          h.path.attrs({
            d: chevronPath,
            fill: "none",
            stroke: "currentColor",
            "stroke-width": "2",
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          }),
        ),
    );
  return showLabel ? effectField(h, label, control) : control;
};

export const nativeSelect = <Message>(
  {
    label,
    options,
    value,
    disabled = false,
    variant = "outline",
    showLabel = true,
    attributes = [],
    onChange,
  }: NativeSelectProps & {
    disabled?: boolean;
    variant?: "outline" | "ghost";
    showLabel?: boolean;
    attributes?: ReadonlyArray<Attribute<Message> | ChildAttribute>;
    onChange: (value: string) => Message;
  },
  h: HtmlBuilder<Message>,
): Html => {
  const control = h.span
    .attr("data-slot", "native-select-wrapper")
    .class(wrapperClassName)
    .children([
      applyAttributes(h.select, [
        attribute("data-slot", "native-select"),
        attribute(
          "class",
          variant === "ghost"
            ? (stylex.props(styles.control, styles.ghost).className ?? "")
            : controlClassName,
        ),
        ...(showLabel ? [] : [attribute("aria-label", label)]),
        property("value", value),
        booleanAttribute("disabled", disabled),
        listen("change", ({ value }: { value: string }) => onChange(value)),
        ...attributes,
      ]).children(
        options.map((option) =>
          h.option
            .key(option.value)
            .attr("data-slot", "native-select-option")
            .class(optionClassName)
            .attr("value", option.value)
            .children([option.label]),
        ),
      ),
      h.svg
        .attr("data-slot", "native-select-icon")
        .class(iconClassName)
        .attr("viewBox", "0 0 24 24")
        .attr("aria-hidden", `${true}`)
        .children([
          h.path
            .attr("d", chevronPath)
            .attr("fill", "none")
            .attr("stroke", "currentColor")
            .attr("stroke-width", "2")
            .attr("stroke-linecap", "round")
            .attr("stroke-linejoin", "round")
            .children([]),
        ]),
    ]);
  return showLabel ? field(label, control, h) : control;
};

export const createNativeSelect = ({
  label,
  options,
  value,
}: NativeSelectProps) => {
  const wrapper = document.createElement("span");
  wrapper.dataset.slot = "native-select-wrapper";
  wrapper.className = wrapperClassName;

  const select = document.createElement("select");
  select.dataset.slot = "native-select";
  select.className = controlClassName;
  for (const option of options) {
    const selected = option.value === value;
    const entry = new Option(option.label, option.value, selected, selected);
    entry.dataset.slot = "native-select-option";
    entry.className = optionClassName;
    select.add(entry);
  }

  const svgNamespace = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(svgNamespace, "svg");
  icon.dataset.slot = "native-select-icon";
  icon.setAttribute("class", iconClassName);
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("aria-hidden", "true");
  const chevron = document.createElementNS(svgNamespace, "path");
  chevron.setAttribute("d", chevronPath);
  chevron.setAttribute("fill", "none");
  chevron.setAttribute("stroke", "currentColor");
  chevron.setAttribute("stroke-width", "2");
  chevron.setAttribute("stroke-linecap", "round");
  chevron.setAttribute("stroke-linejoin", "round");
  icon.append(chevron);

  wrapper.append(select, icon);
  const element = createField({ label, content: wrapper, control: select });
  return { element, select };
};
