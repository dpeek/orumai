import * as stylex from "@stylexjs/stylex";
import { Effect, Layer, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { BrowserHost, Html as EffectHtml } from "effect/ui/html";
import { Dialog } from "effect/ui/kit";
import { CustomElement } from "foldkit";
import type { Html, HtmlBuilder } from "foldkit/html";
import { buttonClassName } from "./button.ts";
import { dialogStyles, modalStyles } from "./dialog-surface.ts";
import { focusRingStyles } from "./focus-ring.ts";
import { layerContentAttribute, PlaceLayerContent } from "./layer-content.ts";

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
  contentInSlots: Schema.optionalKey(Schema.Boolean),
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
const element = CustomElement.define({
  tag: "orumai-modal-dialog",
  properties: { config: Config },
  events: {
    dismissed: Events.cases.Dismissed,
    closed: Events.cases.Closed,
  },
});

const contentId = (id: string) => `${id}-form-content`;
const actionsId = (id: string) => `${id}-header-actions`;

export const Modal = EffectHtml.component({
  name: "OrumaiModalDialog",
  props: Schema.Struct(element.properties),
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
      contentInSlots,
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
                              contentInSlots
                                ? h.slots.headerActions
                                : hasHeaderActions
                                  ? h.div
                                      .attr(
                                        "data-slot",
                                        "dialog-header-actions",
                                      )
                                      .onMount(
                                        PlaceLayerContent({
                                          id: actionsId(id),
                                        }),
                                      )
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
                  contentInSlots
                    ? h.slots.content
                    : h.div.onMount(PlaceLayerContent({ id: contentId(id) })),
                ),
            ),
        ) ?? h.div,
    });
  },
});

export const registerModalDialog = () => {
  if (customElements.get(element.tag)) return;
  BrowserHost.defineElement(element.tag, Modal, {
    props: { config: { id: "", title: "", open: false, pending: false } },
  }).pipe(Layer.launch, Effect.runFork);
};

export const modalDialog = <Message>(
  props: Omit<
    typeof Config.Type,
    "contentInSlots" | "hasHeaderActions" | "size"
  > & {
    content: Html;
    headerActions?: ReadonlyArray<Html>;
    size?: typeof Config.Type.size;
    onDismiss: () => Message;
    onClosed?: () => Message;
    onUnmount?: () => Message;
  },
  h: HtmlBuilder<Message>,
): Html => {
  const view = element.withMessage(h);
  const {
    content,
    headerActions,
    size,
    onDismiss,
    onClosed,
    onUnmount,
    ...config
  } = props;
  const hasHeaderActions = (headerActions?.length ?? 0) > 0;
  return h.div(
    [
      h.Key(config.id),
      ...(config.open && onUnmount ? [h.OnUnmount(onUnmount())] : []),
    ],
    [
      h.div(
        [h.Hidden(true)],
        [
          h.div(
            [layerContentAttribute(h), h.Id(contentId(config.id))],
            [content],
          ),
          h.div(
            [
              layerContentAttribute(h),
              h.Id(actionsId(config.id)),
              h.Class(stylex.props(styles.headerActions).className ?? ""),
            ],
            [...(headerActions ?? [])],
          ),
        ],
      ),
      view([
        view.Config({ ...config, ...(size ? { size } : {}), hasHeaderActions }),
        view.OnDismissed(() => onDismiss()),
        ...(onClosed ? [view.OnClosed(() => onClosed())] : []),
      ]),
    ],
  );
};
