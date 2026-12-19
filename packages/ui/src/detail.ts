import { Html as BrowserHtml } from "effect/ui/html";
import * as stylex from "@stylexjs/stylex";
import type { View } from "effect/ui";
import type { Html as EffectHtml } from "effect/ui/html";
import { controls } from "./tokens.stylex.ts";

type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const styles = stylex.create({
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: "0.5rem 1rem",
  },
  name: {
    flex: "1 1 14rem",
    minInlineSize: 0,
    margin: 0,
    fontSize: "1.5rem",
    fontWeight: 650,
    lineHeight: 1.25,
    overflowWrap: "anywhere",
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "0.25rem",
    minInlineSize: 0,
  },
  properties: {
    display: "flex",
    alignItems: "baseline",
    flexWrap: "wrap",
    gap: "0.5rem 1.5rem",
    margin: 0,
    fontSize: "0.875rem",
  },
  property: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    gap: "0.25rem 0.625rem",
    minInlineSize: 0,
  },
  term: { color: controls.mutedForeground },
  value: { margin: 0, overflowWrap: "anywhere" },
  section: {
    minInlineSize: 0,
    paddingBlockStart: "0.75rem",
    borderBlockStartColor: controls.border,
    borderBlockStartStyle: "solid",
    borderBlockStartWidth: 1,
  },
  label: {
    display: "flex",
    alignItems: "baseline",
    gap: "0.5rem",
    margin: 0,
    fontSize: "0.9375rem",
    fontWeight: 600,
    lineHeight: 1.5,
  },
  count: {
    color: controls.mutedForeground,
    fontSize: "0.8125rem",
    fontWeight: 400,
  },
});

type Actions = { actions?: readonly Html[] };
const actions = <Message>(props: Actions, h: HtmlBuilder<Message>) =>
  props.actions?.length
    ? [
        h.div
          .attr("data-slot", "detail-actions")
          .class(stylex.props(styles.actions).className ?? "")
          .children([...props.actions]),
      ]
    : [];

export const detailHeader = <Message>(
  props: Actions & { title: string | Html },
  h: HtmlBuilder<Message>,
) =>
  h.header
    .attr("data-slot", "detail-header")
    .class(stylex.props(styles.header).className ?? "")
    .children([
      typeof props.title === "string"
        ? h.h1
            .attr("data-slot", "detail-title")
            .class(stylex.props(styles.name).className ?? "")
            .children([props.title])
        : props.title,
      ...actions(props, h),
    ]);

export const detailProperties = <Message>(
  fields: readonly { label: string; value: string | Html }[],
  h: HtmlBuilder<Message>,
) =>
  h.dl
    .attr("data-slot", "detail-properties")
    .class(stylex.props(styles.properties).className ?? "")
    .children(
      fields.map(({ label, value }) =>
        h.div
          .key(label)
          .class(stylex.props(styles.property).className ?? "")
          .children([
            h.dt
              .class(stylex.props(styles.term).className ?? "")
              .children([label]),
            h.dd
              .class(stylex.props(styles.value).className ?? "")
              .children([value]),
          ]),
      ),
    );

export const detailSection = <Message>(
  props: Actions & {
    title: string;
    count?: number;
    content: readonly Html[];
  },
  h: HtmlBuilder<Message>,
) =>
  h.section
    .attr("aria-label", props.title)
    .attr("data-slot", "detail-section")
    .class(stylex.props(styles.section).className ?? "")
    .children([
      h.div
        .attr("data-slot", "detail-heading")
        .class(stylex.props(styles.header).className ?? "")
        .children([
          h.h2
            .attr("data-slot", "detail-section-title")
            .class(stylex.props(styles.label).className ?? "")
            .children([
              props.title,
              ...(props.count === undefined
                ? []
                : [
                    h.span
                      .class(stylex.props(styles.count).className ?? "")
                      .children([String(props.count)]),
                  ]),
            ]),
          ...actions(props, h),
        ]),
      ...props.content,
    ]);

export const effectDetailHeader = <Message>(
  title: View.Input<NoInfer<Message>>,
  actions: View.Children<NoInfer<Message>, never>,
  h: EffectHtml.H<Message>,
) =>
  h.header
    .attr("data-slot", "detail-header")
    .class(stylex.props(styles.header).className ?? "")
    .children(
      typeof title === "string"
        ? h.h1
            .attr("data-slot", "detail-title")
            .class(stylex.props(styles.name).className ?? "")
            .children(title)
        : title,
      (typeof title === "string" || actions.length > 0) &&
        h.div
          .attr("data-slot", "detail-actions")
          .class(stylex.props(styles.actions).className ?? "")
          .children(...actions),
    );

export const effectDetailProperties = <Message>(
  fields: readonly { label: string; value: View.Input<NoInfer<Message>> }[],
  h: EffectHtml.H<Message>,
) =>
  h.dl
    .attr("data-slot", "detail-properties")
    .class(stylex.props(styles.properties).className ?? "")
    .children(
      fields.map(({ label, value }) =>
        h.div
          .key(label)
          .class(stylex.props(styles.property).className ?? "")
          .children(
            h.dt
              .class(stylex.props(styles.term).className ?? "")
              .children(label),
            h.dd
              .class(stylex.props(styles.value).className ?? "")
              .children(value),
          ),
      ),
    );

export const effectDetailSection = <Message>(
  {
    title,
    count,
    actions,
    content,
  }: {
    title: string;
    count?: number;
    actions?: View.Input<NoInfer<Message>>;
    content: View.Input<NoInfer<Message>>;
  },
  h: EffectHtml.H<Message>,
) =>
  h.section
    .attrs({ "aria-label": title, "data-slot": "detail-section" })
    .class(stylex.props(styles.section).className ?? "")
    .children(
      h.div
        .attr("data-slot", "detail-heading")
        .class(stylex.props(styles.header).className ?? "")
        .children(
          h.h2
            .class(stylex.props(styles.label).className ?? "")
            .children(
              title,
              count !== undefined &&
                h.span
                  .class(stylex.props(styles.count).className ?? "")
                  .children(String(count)),
            ),
          actions &&
            h.div
              .attr("data-slot", "detail-actions")
              .class(stylex.props(styles.actions).className ?? "")
              .children(actions),
        ),
      content,
    );
