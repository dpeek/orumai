import { Html as BrowserHtml } from "effect/ui/html";
import {
  type Attribute,
  type ChildAttribute,
  attribute,
  applyAttributes,
} from "./view-attributes.ts";
import * as stylex from "@stylexjs/stylex";
import type { View } from "effect/ui";
import type { Html as EffectHtml } from "effect/ui/html";
import { effectSpinnerIcon, spinnerIcon } from "./spinner.ts";
import { controls } from "./tokens.stylex.ts";

type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const styles = stylex.create({
  field: { display: "grid", gap: "0.5rem" },
  label: { fontSize: "0.875rem", fontWeight: 500, lineHeight: 1.25 },
  group: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: "1rem",
    minInlineSize: 0,
  },
  heading: { margin: 0, fontSize: "1rem", fontWeight: 600, lineHeight: 1.5 },
  control: {
    boxSizing: "border-box",
    inlineSize: "100%",
    minInlineSize: 0,
    minBlockSize: "2.25rem",
    paddingBlock: "0.375rem",
    paddingInlineStart: "0.625rem",
    paddingInlineEnd: "0.625rem",
    borderColor: {
      default: controls.border,
      ":focus-visible": controls.focus,
      '[aria-invalid="true"]': controls.destructive,
    },
    borderStyle: "solid",
    borderWidth: 1,
    borderRadius: controls.radius,
    backgroundColor: "transparent",
    color: controls.foreground,
    fontFamily: "inherit",
    fontSize: { default: "1rem", "@media (min-width: 768px)": "0.875rem" },
    lineHeight: 1.5,
    outlineStyle: "none",
    boxShadow: {
      ":focus-visible": `0 0 0 1px color-mix(in srgb, ${controls.focus} 35%, transparent)`,
      ':focus-visible[aria-invalid="true"]': `0 0 0 1px color-mix(in srgb, ${controls.destructive} 35%, transparent)`,
    },
    "::placeholder": { color: controls.mutedForeground },
  },
  asyncSave: { display: "block", position: "relative", minInlineSize: 0 },
  asyncSaveControl: { paddingInlineEnd: "2.25rem" },
  asyncSaveIndicator: {
    position: "absolute",
    insetBlock: 0,
    insetInlineEnd: "0.625rem",
    display: "grid",
    alignItems: "center",
    pointerEvents: "none",
  },
  asyncSaveStatus: {
    position: "absolute",
    inlineSize: 1,
    blockSize: 1,
    overflow: "hidden",
    clipPath: "inset(50%)",
    whiteSpace: "nowrap",
  },
  textarea: { minBlockSize: "4rem", resize: "vertical" },
  grouped: {
    borderStyle: "none",
    borderRadius: 0,
    boxShadow: { ":focus-visible": "none" },
  },
});

export const fieldClassNames = {
  root: stylex.props(styles.field).className ?? "",
  label: stylex.props(styles.label).className ?? "",
};

export const effectField = <Message>(
  h: EffectHtml.H<Message>,
  label: string,
  control: View.Content<Message>,
) =>
  h.label
    .class(fieldClassNames.root)
    .attr("data-slot", "field")
    .children(
      h.span
        .class(fieldClassNames.label)
        .attr("data-slot", "field-label")
        .children(label),
      control,
    );

let nextFieldId = 0;

export const createField = ({
  label,
  content,
  control,
  showLabel = true,
}: {
  label: string;
  content: HTMLElement;
  control?: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  showLabel?: boolean;
}) => {
  const element = document.createElement("div");
  element.dataset.slot = "field";
  element.className = fieldClassNames.root;
  if (showLabel) {
    const caption = control
      ? document.createElement("label")
      : document.createElement("span");
    caption.dataset.slot = "field-label";
    caption.className = fieldClassNames.label;
    caption.textContent = label;
    if (caption instanceof HTMLLabelElement && control) {
      control.id ||= `field-${++nextFieldId}`;
      caption.htmlFor = control.id;
    } else {
      caption.id = `field-label-${++nextFieldId}`;
      element.setAttribute("role", "group");
      element.setAttribute("aria-labelledby", caption.id);
    }
    element.append(caption);
  } else control?.setAttribute("aria-label", label);
  element.append(content);
  return element;
};

export const createFieldGroup = (label: string, ...fields: HTMLElement[]) => {
  const element = document.createElement("section");
  element.dataset.slot = "field-group";
  element.className = stylex.props(styles.group).className ?? "";
  const heading = document.createElement("h3");
  heading.id = `field-group-${++nextFieldId}`;
  heading.className = stylex.props(styles.heading).className ?? "";
  heading.textContent = label;
  element.setAttribute("aria-labelledby", heading.id);
  element.append(heading, ...fields);
  return element;
};

export const inputGroupControlClassName = (multiline: boolean) =>
  stylex.props(styles.control, multiline && styles.textarea, styles.grouped)
    .className ?? "";

export const field = <Message>(
  label: string,
  control: Html,
  h: HtmlBuilder<Message>,
  controlId?: string,
): Html => {
  const root = [
    attribute("data-slot", "field"),
    attribute("class", fieldClassNames.root),
  ];
  const caption = [
    attribute("data-slot", "field-label"),
    attribute("class", fieldClassNames.label),
  ];
  return controlId
    ? applyAttributes(h.div, root).children([
        applyAttributes(h.label, [
          ...caption,
          attribute("for", controlId),
        ]).children([label]),
        control,
      ])
    : applyAttributes(h.label, root).children([
        applyAttributes(h.span, caption).children([label]),
        control,
      ]);
};

export const inputClassName = stylex.props(styles.control).className ?? "";

export const input = <Message>(
  attributes: ReadonlyArray<Attribute<Message> | ChildAttribute>,
  h: HtmlBuilder<Message>,
): Html =>
  applyAttributes(h.input, [
    ...attributes,
    attribute("data-slot", "input"),
    attribute("class", inputClassName),
  ]);

export const asyncSaveInput = <Message>(
  options: {
    attributes: ReadonlyArray<Attribute<Message> | ChildAttribute>;
    saving: boolean;
  },
  h: HtmlBuilder<Message>,
): Html =>
  h.span
    .attr("data-slot", "async-save-input")
    .class(stylex.props(styles.asyncSave).className ?? "")
    .children([
      applyAttributes(h.input, [
        ...options.attributes,
        attribute("data-slot", "input"),
        attribute(
          "class",
          stylex.props(styles.control, styles.asyncSaveControl).className ?? "",
        ),
      ]),
      h.span
        .attr("data-slot", "async-save-indicator")
        .class(stylex.props(styles.asyncSaveIndicator).className ?? "")
        .children(options.saving ? [spinnerIcon(h, 16)] : []),
      h.span
        .attr("role", "status")
        .class(stylex.props(styles.asyncSaveStatus).className ?? "")
        .children(options.saving ? ["Saving…"] : []),
    ]);

export const effectAsyncSaveInput = <Message>(
  h: EffectHtml.H<Message>,
  control: EffectHtml.H<Message>["input"],
  saving: boolean,
) =>
  h.span
    .class(stylex.props(styles.asyncSave).className ?? "")
    .attr("data-slot", "async-save-input")
    .children(
      control
        .class(
          stylex.props(styles.control, styles.asyncSaveControl).className ?? "",
        )
        .attr("data-slot", "input"),
      h.span
        .class(stylex.props(styles.asyncSaveIndicator).className ?? "")
        .attr("data-slot", "async-save-indicator")
        .children(saving ? effectSpinnerIcon(h, 16) : undefined),
      h.span
        .class(stylex.props(styles.asyncSaveStatus).className ?? "")
        .attr("role", "status")
        .children(saving ? "Saving…" : ""),
    );

export const textareaClassName =
  stylex.props(styles.control, styles.textarea).className ?? "";

export const textarea = <Message>(
  attributes: ReadonlyArray<Attribute<Message>>,
  h: HtmlBuilder<Message>,
): Html =>
  applyAttributes(h.textarea, [
    ...attributes,
    attribute("data-slot", "textarea"),
    attribute("class", textareaClassName),
  ]);
