import { Html as BrowserHtml } from "effect/ui/html";
import {
  applyAttributes,
  attribute,
  booleanAttribute,
  listen,
} from "./view-attributes.ts";
import * as stylex from "@stylexjs/stylex";
import type { Html } from "effect/ui/html";
import { createField, effectField, field } from "./field.ts";
import { effectOutlineIcon, outlineIcon } from "./icons.ts";
import { alertColors, controls } from "./tokens.stylex.ts";

type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const styles = stylex.create({
  root: { display: "grid", gap: "0.375rem", minInlineSize: 0 },
  compact: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: "0.5rem",
    boxSizing: "border-box",
    minBlockSize: "2.25rem",
    paddingInline: "0.625rem",
    borderStyle: "solid",
    borderWidth: 1,
    borderColor: { default: controls.border, ":focus-within": controls.focus },
    borderRadius: controls.pillRadius,
    backgroundColor: {
      default: controls.surface,
      "@media (hover: hover)": {
        ":hover:not([data-disabled])": controls.hover,
      },
    },
    boxShadow: {
      ":focus-within": `0 0 0 1px color-mix(in srgb, ${controls.focus} 35%, transparent)`,
    },
    color: controls.mutedForeground,
    fontSize: "0.875rem",
    opacity: { ":is([data-disabled])": 0.55 },
  },
  invalid: {
    borderColor: {
      default: alertColors.error,
      ":focus-within": alertColors.error,
    },
  },
  control: {
    position: "absolute",
    inset: 0,
    inlineSize: "100%",
    blockSize: "100%",
    margin: 0,
    opacity: 0,
    cursor: { default: "pointer", ":disabled": "default" },
  },
  fileName: {
    contain: "inline-size",
    flexGrow: 1,
    minInlineSize: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  feedback: {
    margin: 0,
    color: controls.mutedForeground,
    fontSize: "0.875rem",
    ":empty": { display: "none" },
  },
  error: { color: alertColors.error },
});

const uploadIconPath = "M12 15V3m-4 4 4-4 4 4M4 15v5h16v-5";
const controlClassName = stylex.props(styles.control).className ?? "";
const triggerClassName = (invalid = false) =>
  stylex.props(styles.compact, invalid && styles.invalid).className ?? "";

// Crease's compact File Input layout with a native picker and a separate file list.
type FileInputProps<Message> = {
  id: string;
  label: string;
  multiple?: boolean;
  disabled?: boolean;
  pending?: boolean;
  error?: string | null;
  onChange: Message;
};

export const fileInput = <Message>(
  props: FileInputProps<Message>,
  h: HtmlBuilder<Message>,
) => {
  const disabled = props.disabled === true || props.pending === true;
  const errorId = `${props.id}-error`;
  return h.div
    .attr("data-slot", "file-input")
    .class(stylex.props(styles.root).className ?? "")
    .children([
      field(
        props.label,
        applyAttributes(h.span, [
          attribute("data-slot", "file-input-trigger"),
          ...(disabled ? [attribute("data-disabled", "")] : []),
          attribute("class", triggerClassName(!!props.error)),
        ]).children([
          applyAttributes(h.input, [
            attribute("id", props.id),
            attribute("type", "file"),
            booleanAttribute("multiple", props.multiple === true),
            booleanAttribute("disabled", disabled),
            listen("change", () => props.onChange),
            attribute("data-slot", "file-input-control"),
            ...(props.error
              ? [
                  attribute("aria-invalid", true),
                  attribute("aria-describedby", errorId),
                ]
              : []),
            attribute("class", controlClassName),
          ]),
          outlineIcon(h, [uploadIconPath]),
          h.span
            .attr("aria-hidden", `${true}`)
            .children([props.multiple ? "Choose files" : "Choose file"]),
        ]),
        h,
      ),
      h.p
        .attr("id", errorId)
        .attr("role", "alert")
        .class(stylex.props(styles.feedback, styles.error).className ?? "")
        .children(props.error ? [props.error] : []),
      h.p
        .attr("role", "status")
        .class(stylex.props(styles.feedback).className ?? "")
        .children(props.pending ? ["Reading files…"] : []),
    ]);
};

export const effectFileInput = <Message>(
  h: Html.H<Message>,
  props: FileInputProps<Message>,
) => {
  const disabled = props.disabled === true || props.pending === true;
  const errorId = `${props.id}-error`;
  return h.div
    .class(stylex.props(styles.root).className ?? "")
    .attr("data-slot", "file-input")
    .children(
      effectField(
        h,
        props.label,
        h.span
          .class(triggerClassName(!!props.error))
          .attrs({
            "data-slot": "file-input-trigger",
            "data-disabled": disabled ? "" : undefined,
          })
          .children(
            h.input
              .class(controlClassName)
              .attrs({
                id: props.id,
                type: "file",
                multiple: props.multiple ? "" : undefined,
                "data-slot": "file-input-control",
                "aria-invalid": props.error ? "true" : undefined,
                "aria-describedby": props.error ? errorId : undefined,
              })
              .disabled(disabled)
              .on("change", props.onChange),
            effectOutlineIcon(h, [uploadIconPath]),
            h.span
              .attr("aria-hidden", "true")
              .children(props.multiple ? "Choose files" : "Choose file"),
          ),
      ),
      h.p
        .attrs({ id: errorId, role: "alert" })
        .class(stylex.props(styles.feedback, styles.error).className ?? "")
        .children(props.error),
      h.p
        .attr("role", "status")
        .class(stylex.props(styles.feedback).className ?? "")
        .children(props.pending ? "Reading files…" : undefined),
    );
};

export const createFileInput = ({
  label,
  accept,
  required = false,
}: {
  label: string;
  accept: string;
  required?: boolean;
}) => {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = accept;
  input.required = required;
  input.dataset.slot = "file-input-control";
  input.className = controlClassName;

  const caption = document.createElement("output");
  caption.setAttribute("aria-hidden", "true");
  caption.className = stylex.props(styles.fileName).className ?? "";
  caption.defaultValue = "Choose file";
  input.addEventListener("change", () => {
    caption.value = input.files?.[0]?.name ?? caption.defaultValue;
  });

  const svgNamespace = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(svgNamespace, "svg");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("width", "16");
  icon.setAttribute("height", "16");
  icon.setAttribute("fill", "none");
  icon.setAttribute("stroke", "currentColor");
  icon.setAttribute("stroke-width", "2");
  icon.setAttribute("stroke-linecap", "round");
  icon.setAttribute("stroke-linejoin", "round");
  icon.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svgNamespace, "path");
  path.setAttribute("d", uploadIconPath);
  icon.append(path);

  const trigger = document.createElement("span");
  trigger.dataset.slot = "file-input-trigger";
  trigger.className = triggerClassName();
  trigger.append(input, icon, caption);
  const element = createField({ label, content: trigger, control: input });
  return { element, input };
};
