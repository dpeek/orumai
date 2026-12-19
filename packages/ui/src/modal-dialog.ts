import type { View } from "effect/ui";
import { applyAttributes, onRemove } from "./view-attributes.ts";
import * as stylex from "@stylexjs/stylex";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html as EffectHtml } from "effect/ui/html";
import { Dialog } from "effect/ui/kit";
import { buttonClassName } from "./button.ts";
import { dialogStyles, modalStyles } from "./dialog-surface.ts";
import { focusRingStyles } from "./focus-ring.ts";

type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = EffectHtml.H<Message>;

const styles = stylex.create({
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "0.5rem",
  },
  close: { marginBlock: "-0.25rem" },
  closeIcon: { inlineSize: "1.125rem", blockSize: "1.125rem" },
  headerActions: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    gap: "0.25rem",
  },
  wide: { inlineSize: "min(36rem, calc(100% - 2rem))" },
  extraWide: { inlineSize: "min(50rem, calc(100% - 2rem))" },
  form: { display: "grid", gap: "0.625rem" },
});

export const dialogFormClassName = stylex.props(styles.form).className ?? "";

const Config = Schema.Struct({
  id: Schema.String,
  open: Schema.Boolean,
  title: Schema.String,
  triggerId: Schema.optionalKey(Schema.String),
  pending: Schema.Boolean,
  size: Schema.optionalKey(Schema.Literals(["wide", "extra-wide"])),
  padded: Schema.optionalKey(Schema.Boolean),
  showHeader: Schema.optionalKey(Schema.Boolean),
  showCloseButton: Schema.optionalKey(Schema.Boolean),
  focusClose: Schema.optionalKey(Schema.Boolean),
  hasHeaderActions: Schema.optionalKey(Schema.Boolean),
});

const Events = UiSchema.TaggedEnum({ Dismissed: {}, Closed: {} });
export const Modal = EffectHtml.component({
  name: "OrumaiModalDialog",
  props: Schema.Struct({ config: Config }),
  slots: ["content", "headerActions"],
  model: Schema.Void,
  message: Events,
  events: Events,
}).make({
  init: () => undefined,
  update: {
    Dismissed: ($, event) => $.emit(event),
    Closed: ($, event) => $.emit(event),
  },
  view: (h) => {
    const {
      id,
      open,
      title,
      triggerId,
      pending,
      size,
      padded,
      showHeader,
      showCloseButton,
      focusClose,
      hasHeaderActions,
    } = h.props.config;
    return Dialog(h, {
      key: id,
      props: {
        id,
        open,
        triggerId,
        keepMounted: true,
        disablePointerDismissal: pending,
      },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => (pending ? undefined : Events.Dismissed()),
        Settled: ({ open }) => (open ? undefined : Events.Closed()),
      },
      view: (parts) =>
        parts.portal(h.div)?.children(
          parts.backdrop(
            h.div
              .class(
                stylex.props(modalStyles.backdrop, modalStyles.fade)
                  .className ?? "",
              )
              .attr("data-slot", "dialog-overlay"),
          ),
          parts
            .viewport(
              h.div.class(stylex.props(modalStyles.viewport).className ?? ""),
            )
            .children(
              parts
                .popup(
                  h.div
                    .class(
                      stylex.props(
                        modalStyles.panel,
                        modalStyles.fade,
                        dialogStyles.surface,
                        size === "wide" && styles.wide,
                        size === "extra-wide" && styles.extraWide,
                        padded !== false && dialogStyles.padding,
                        focusRingStyles.inset,
                      ).className ?? "",
                    )
                    .attr("data-slot", "dialog-content"),
                )
                .children(
                  showHeader === false
                    ? parts.title(h.h2.attr("hidden", "")).children(title)
                    : h.header
                        .class(stylex.props(styles.header).className ?? "")
                        .attr("data-slot", "dialog-header")
                        .children(
                          parts
                            .title(
                              h.h2
                                .class(
                                  stylex.props(dialogStyles.title).className ??
                                    "",
                                )
                                .attr("data-slot", "dialog-title"),
                            )
                            .children(title),
                          h.div
                            .class(
                              stylex.props(styles.headerActions).className ??
                                "",
                            )
                            .children(
                              hasHeaderActions
                                ? h.slots.headerActions
                                : undefined,
                              showCloseButton === false
                                ? undefined
                                : parts
                                    .close(
                                      h.button
                                        .class(
                                          `${buttonClassName({ variant: "ghost", size: "icon-sm" })} ${stylex.props(styles.close).className ?? ""}`,
                                        )
                                        .attrs({
                                          "aria-label": "Close",
                                          "data-slot": "dialog-close",
                                          autofocus: focusClose
                                            ? ""
                                            : undefined,
                                        })
                                        .disabled(pending),
                                    )
                                    .children(
                                      h.svg
                                        .class(
                                          stylex.props(styles.closeIcon)
                                            .className ?? "",
                                        )
                                        .attrs({
                                          "aria-hidden": "true",
                                          viewBox: "0 0 24 24",
                                          fill: "none",
                                          stroke: "currentColor",
                                          "stroke-width": "2",
                                          "stroke-linecap": "round",
                                        })
                                        .children(
                                          h.path.attr(
                                            "d",
                                            "M6 6l12 12M6 18L18 6",
                                          ),
                                        ),
                                    ),
                            ),
                        ),
                  h.slots.content,
                ),
            ),
        ) ?? h.div,
    });
  },
});

export const modalDialog = <Message>(
  props: Omit<typeof Config.Type, "hasHeaderActions" | "size"> & {
    content: Html;
    headerActions?: ReadonlyArray<Html>;
    size?: typeof Config.Type.size;
    onDismiss: () => Message;
    onClosed?: () => Message;
    onUnmount?: () => Message;
  },
  h: HtmlBuilder<Message>,
): Html => {
  const { content, headerActions, onDismiss, onClosed, onUnmount, ...config } =
    props;
  return applyAttributes(
    h.div.key(config.id),
    config.open && onUnmount ? [onRemove(h, onUnmount())] : [],
  ).children(
    Modal(h, {
      key: config.id,
      props: {
        config: {
          ...config,
          hasHeaderActions: Boolean(headerActions?.length),
        },
      },
      slots: {
        content: h.div.children(content),
        headerActions: h.div
          .class(stylex.props(styles.headerActions).className ?? "")
          .children(headerActions ?? []),
      },
      onEmit: { Dismissed: onDismiss, Closed: onClosed ?? (() => undefined) },
    }),
  );
};
