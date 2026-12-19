import { Html as BrowserHtml } from "effect/ui/html";
import * as stylex from "@stylexjs/stylex";
import type { View } from "effect/ui";
import type { Html as EffectHtml } from "effect/ui/html";
import { controls } from "./tokens.stylex.ts";

type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const styles = stylex.create({
  root: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: "1.5rem",
    minInlineSize: 0,
    padding: { default: "1.5rem", "@media (min-width: 48rem)": "3rem" },
    textAlign: "center",
  },
  header: {
    display: "grid",
    justifyItems: "center",
    gap: "0.5rem",
    maxInlineSize: "24rem",
  },
  media: {
    display: "grid",
    placeItems: "center",
    inlineSize: "2.5rem",
    blockSize: "2.5rem",
    marginBlockEnd: "0.5rem",
    borderRadius: controls.radius,
    backgroundColor: controls.mutedSurface,
    color: controls.foreground,
  },
  title: {
    margin: 0,
    fontSize: "1.125rem",
    fontWeight: 500,
    letterSpacing: "-0.025em",
    lineHeight: 1.5,
    textWrap: "balance",
  },
  description: {
    margin: 0,
    color: controls.mutedForeground,
    fontSize: "0.875rem",
    lineHeight: 1.625,
  },
  content: { display: "flex", justifyContent: "center", maxInlineSize: "100%" },
});

export const effectEmpty = <Message>(
  {
    title,
    icon,
    description,
    action,
  }: {
    title: string;
    icon: View.Input<NoInfer<Message>>;
    description?: View.Input<NoInfer<Message>>;
    action?: View.Input<NoInfer<Message>>;
  },
  h: EffectHtml.H<Message>,
) =>
  h.div
    .attr("data-slot", "empty")
    .class(stylex.props(styles.root).className ?? "")
    .children(
      h.div
        .attr("data-slot", "empty-header")
        .class(stylex.props(styles.header).className ?? "")
        .children(
          h.div
            .attrs({ "data-slot": "empty-icon", "aria-hidden": "true" })
            .class(stylex.props(styles.media).className ?? "")
            .children(icon),
          h.h2
            .attr("data-slot", "empty-title")
            .class(stylex.props(styles.title).className ?? "")
            .children(title),
          description &&
            h.p
              .attr("data-slot", "empty-description")
              .class(stylex.props(styles.description).className ?? "")
              .children(description),
        ),
      action &&
        h.div
          .attr("data-slot", "empty-content")
          .class(stylex.props(styles.content).className ?? "")
          .children(action),
    );

export const empty = <Message>(
  props: {
    title: string;
    icon: Html;
    description?: string | Html;
    action?: Html;
  },
  h: HtmlBuilder<Message>,
): Html =>
  h.div
    .attr("data-slot", "empty")
    .class(stylex.props(styles.root).className ?? "")
    .children([
      h.div
        .attr("data-slot", "empty-header")
        .class(stylex.props(styles.header).className ?? "")
        .children([
          h.div
            .attr("data-slot", "empty-icon")
            .attr("aria-hidden", `${true}`)
            .class(stylex.props(styles.media).className ?? "")
            .children([props.icon]),
          h.h2
            .attr("data-slot", "empty-title")
            .class(stylex.props(styles.title).className ?? "")
            .children([props.title]),
          ...(props.description
            ? [
                h.p
                  .attr("data-slot", "empty-description")
                  .class(stylex.props(styles.description).className ?? "")
                  .children([props.description]),
              ]
            : []),
        ]),
      ...(props.action
        ? [
            h.div
              .attr("data-slot", "empty-content")
              .class(stylex.props(styles.content).className ?? "")
              .children([props.action]),
          ]
        : []),
    ]);
