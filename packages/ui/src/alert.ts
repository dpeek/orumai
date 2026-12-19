import { Html as BrowserHtml } from "effect/ui/html";
import { applyAttributes, key, attribute } from "./view-attributes.ts";
import * as stylex from "@stylexjs/stylex";
import type { View } from "effect/ui";
import type { Html as EffectHtml } from "effect/ui/html";
import { outlineIcon } from "./icons.ts";
import { alertColors, controls } from "./tokens.stylex.ts";

// Adapted from CreaseUI's StyleX Alert. See ../THIRD_PARTY_NOTICES.md.

type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const styles = stylex.create({
  root: {
    display: "grid",
    gridTemplateColumns: "1rem minmax(0, 1fr)",
    alignItems: "start",
    rowGap: "0.125rem",
    columnGap: "0.75rem",
    boxSizing: "border-box",
    inlineSize: "100%",
    paddingBlock: "0.75rem",
    paddingInline: "1rem",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: controls.border,
    borderRadius: controls.radius,
    backgroundColor: controls.surface,
    fontSize: "0.875rem",
    lineHeight: "1.25rem",
  },
  empty: {
    position: "absolute",
    inlineSize: 1,
    blockSize: 1,
    paddingBlock: 0,
    paddingInline: 0,
    borderWidth: 0,
    overflow: "hidden",
    clipPath: "inset(50%)",
  },
  info: { color: alertColors.info },
  success: { color: alertColors.success },
  warning: { color: alertColors.warning },
  error: { color: alertColors.error },
  icon: {
    gridColumnStart: "1",
    gridRow: "span 2",
    inlineSize: "1rem",
    blockSize: "1rem",
  },
  title: {
    gridColumnStart: "2",
    fontWeight: 500,
    letterSpacing: "-0.025em",
    overflowWrap: "anywhere",
  },
  action: { gridColumnStart: "2", justifySelf: "start" },
});

const icons = {
  info: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z", "M12 11v5m0-8h.01"],
  success: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z", "m8 12 3 3 5-6"],
  warning: ["m12 3 10 17H2L12 3Z", "M12 9v4m0 3h.01"],
  error: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z", "M12 8v4m0 4h.01"],
};

export type AlertSeverity = keyof typeof icons;
export type AlertAnnouncement = "static" | "status" | "alert";

type AlertContent = Readonly<{
  message: string | null;
  severity: AlertSeverity;
  announcement: AlertAnnouncement;
  messageId?: string;
}>;

const rootClassName = (severity: AlertSeverity, empty: boolean) =>
  stylex.props(styles.root, styles[severity], empty && styles.empty)
    .className ?? "";
const iconClassName = stylex.props(styles.icon).className ?? "";
const titleClassName = stylex.props(styles.title).className ?? "";

export const effectAlert = <Message>(
  {
    message,
    severity,
    announcement,
    messageId,
    action,
  }: AlertContent & {
    action?: View.Input<NoInfer<Message>>;
  },
  h: EffectHtml.H<Message>,
) =>
  h.div
    .class(rootClassName(severity, !message))
    .attrs({ "data-slot": "alert", "data-severity": severity })
    .children(
      message &&
        h.svg
          .class(iconClassName)
          .attrs({
            "data-slot": "alert-icon",
            "aria-hidden": "true",
            viewBox: "0 0 24 24",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": "2",
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          })
          .children(...icons[severity].map((path) => h.path.attr("d", path))),
      h.div
        .key("title")
        .class(titleClassName)
        .attrs({
          id: messageId,
          "data-slot": "alert-title",
          role: announcement === "static" ? undefined : announcement,
          "aria-live":
            announcement === "static"
              ? undefined
              : announcement === "alert"
                ? "assertive"
                : "polite",
          "aria-atomic": announcement === "static" ? undefined : "true",
        })
        .children(message ?? ""),
      message &&
        action &&
        h.div
          .key("action")
          .attr("data-slot", "alert-action")
          .class(stylex.props(styles.action).className ?? "")
          .children(action),
    );

export const alert = <Message>(
  {
    message,
    severity,
    announcement,
    messageId,
    action,
  }: AlertContent & Readonly<{ action?: Html | undefined }>,
  h: HtmlBuilder<Message>,
): Html =>
  h.div
    .attr("data-slot", "alert")
    .attr("data-severity", severity)
    .class(rootClassName(severity, !message))
    .children([
      message
        ? h.div
            .key("icon")
            .attr("data-slot", "alert-icon")
            .class(iconClassName)
            .children([outlineIcon(h, icons[severity])])
        : null,
      applyAttributes(h.div, [
        key("title"),
        attribute("data-slot", "alert-title"),
        ...(messageId ? [attribute("id", messageId)] : []),
        ...(announcement === "static"
          ? []
          : [
              attribute("role", announcement),
              attribute(
                "aria-live",
                announcement === "alert" ? "assertive" : "polite",
              ),
              attribute("aria-atomic", true),
            ]),
        attribute("class", titleClassName),
      ]).children(message ? [message] : []),
      ...(message && action
        ? [
            h.div
              .key("action")
              .attr("data-slot", "alert-action")
              .class(stylex.props(styles.action).className ?? "")
              .children([action]),
          ]
        : []),
    ]);

// Shared Alert styling for callers that render directly into the DOM.
export const createAlert = ({
  message,
  severity,
  announcement,
  messageId,
}: AlertContent & { message: string }) => {
  const element = document.createElement("div");
  element.dataset.slot = "alert";
  element.dataset.severity = severity;
  element.className = rootClassName(severity, false);

  const ns = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(ns, "svg");
  icon.dataset.slot = "alert-icon";
  icon.setAttribute("class", iconClassName);
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("fill", "none");
  icon.setAttribute("stroke", "currentColor");
  icon.setAttribute("stroke-width", "2");
  icon.setAttribute("stroke-linecap", "round");
  icon.setAttribute("stroke-linejoin", "round");
  icon.setAttribute("aria-hidden", "true");
  for (const data of icons[severity]) {
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", data);
    icon.append(path);
  }

  const title = document.createElement("div");
  title.dataset.slot = "alert-title";
  title.className = titleClassName;
  title.textContent = message;
  if (messageId) title.id = messageId;
  if (announcement !== "static") {
    title.setAttribute("role", announcement);
    title.setAttribute(
      "aria-live",
      announcement === "alert" ? "assertive" : "polite",
    );
    title.setAttribute("aria-atomic", "true");
  }
  element.append(icon, title);
  return element;
};
