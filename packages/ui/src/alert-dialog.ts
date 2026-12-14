import * as stylex from "@stylexjs/stylex";
import { Effect, Layer, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { BrowserHost, Html as EffectHtml } from "effect/ui/html";
import { Button, Dialog } from "effect/ui/kit";
import { CustomElement } from "foldkit";
import type { Html, HtmlBuilder } from "foldkit/html";
import { effectAlert } from "./alert.ts";
import { buttonClassName } from "./button.ts";
import { dialogStyles } from "./dialog-surface.ts";
import { focusRingStyles } from "./focus-ring.ts";

const motionAllowed = "@media (prefers-reduced-motion: no-preference)";
const styles = stylex.create({
  backdrop: {
    position: "fixed",
    inset: 0,
    backgroundColor: "rgb(0 0 0 / 65%)",
  },
  viewport: {
    position: "fixed",
    inset: 0,
    display: "grid",
    placeItems: "center",
  },
  panel: { display: "grid", gap: "1rem" },
  fade: {
    opacity: {
      default: 1,
      [motionAllowed]: { ":is([data-starting-style], [data-ending-style])": 0 },
    },
    transitionProperty: "opacity",
    transitionDuration: { [motionAllowed]: "120ms" },
    transitionTimingFunction: "ease-out",
  },
});

const Config = Schema.Struct({
  id: Schema.String,
  triggerId: Schema.optionalKey(Schema.String),
  open: Schema.Boolean,
  title: Schema.String,
  description: Schema.String,
  confirmLabel: Schema.String,
  confirmVariant: Schema.optionalKey(
    Schema.Literals(["primary", "destructive"]),
  ),
  pendingLabel: Schema.String,
  pending: Schema.Boolean,
  disabled: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});

const Events = UiSchema.TaggedEnum({
  Dismissed: {},
  Confirmed: {},
  Closed: {},
});
const element = CustomElement.define({
  tag: "orumai-alert-dialog",
  properties: { config: Config },
  events: {
    dismissed: Events.cases.Dismissed,
    confirmed: Events.cases.Confirmed,
    closed: Events.cases.Closed,
  },
});

const Confirmation = EffectHtml.component({
  name: "OrumaiAlertDialog",
  props: Schema.Struct(element.properties),
  model: Schema.Void,
  message: Events,
  events: Events,
}).make({
  init: () => undefined,
  update: {
    Dismissed: ($, event) => $.emit(event),
    Confirmed: ($, event) => $.emit(event),
    Closed: ($, event) => $.emit(event),
  },
  view: (h) => {
    const config = h.props.config;
    return Dialog(h, {
      key: config.id,
      props: {
        id: config.id,
        triggerId: config.triggerId,
        open: config.open,
        modal: true,
        disablePointerDismissal: config.pending,
      },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => (config.pending ? undefined : Events.Dismissed()),
        Settled: ({ open }) => (open ? undefined : Events.Closed()),
      },
      view: (parts) => {
        const cancel = parts.close(
          h.button
            .class(buttonClassName({ variant: "outline", size: "sm" }))
            .attr("data-slot", "button")
            .disabled(config.pending),
        );
        const confirm = Button(h, {
          props: {
            disabled: config.disabled || config.pending,
            focusableWhenDisabled: config.pending,
          },
          onPress: Events.Confirmed(),
        })
          .class(
            buttonClassName({
              variant: config.confirmVariant ?? "destructive",
              size: "sm",
            }),
          )
          .attrs({
            "data-slot": "button",
            "aria-busy": config.pending ? "true" : undefined,
          });
        return (
          parts.portal(h.div)?.children(
            parts.backdrop(
              h.div
                .class(
                  stylex.props(styles.backdrop, styles.fade).className ?? "",
                )
                .attr("data-slot", "alert-dialog-overlay"),
            ),
            parts
              .viewport(
                h.div.class(stylex.props(styles.viewport).className ?? ""),
              )
              .children(
                parts
                  .popup(
                    h.div
                      .class(
                        stylex.props(
                          styles.panel,
                          styles.fade,
                          dialogStyles.surface,
                          dialogStyles.padding,
                          focusRingStyles.inset,
                        ).className ?? "",
                      )
                      .attr("data-slot", "alert-dialog"),
                  )
                  .attr("role", "alertdialog")
                  .children(
                    h.header
                      .class(
                        stylex.props(dialogStyles.alertHeader).className ?? "",
                      )
                      .children(
                        parts
                          .title(
                            h.h2.class(
                              stylex.props(dialogStyles.title).className ?? "",
                            ),
                          )
                          .children(config.title),
                        parts
                          .description(
                            h.p.class(
                              stylex.props(dialogStyles.description)
                                .className ?? "",
                            ),
                          )
                          .children(config.description),
                      ),
                    effectAlert(
                      {
                        message: config.error,
                        severity: "error",
                        announcement: "alert",
                      },
                      h,
                    ),
                    h.div
                      .class(stylex.props(dialogStyles.footer).className ?? "")
                      .attr("data-slot", "dialog-footer")
                      .children(
                        (config.pending
                          ? cancel
                          : parts.initialFocus(cancel)
                        ).children("Cancel"),
                        (config.pending
                          ? parts.initialFocus(confirm)
                          : confirm
                        ).children(
                          config.pending
                            ? config.pendingLabel
                            : config.confirmLabel,
                        ),
                      ),
                  ),
              ),
          ) ?? h.div
        );
      },
    });
  },
});

export const registerAlertDialog = () => {
  if (customElements.get(element.tag)) return;
  BrowserHost.defineElement(element.tag, Confirmation, {
    props: {
      config: {
        id: "",
        open: false,
        title: "",
        description: "",
        confirmLabel: "",
        pendingLabel: "",
        pending: false,
        disabled: false,
        error: null,
      },
    },
  }).pipe(Layer.launch, Effect.runFork);
};

export const alertDialog = <Message>(
  props: typeof Config.Type & {
    onDismiss: () => Message;
    onConfirm: () => Message;
    onClosed?: () => Message;
  },
  h: HtmlBuilder<Message>,
): Html => {
  const view = element.withMessage(h);
  const { onDismiss, onConfirm, onClosed, ...config } = props;
  return view([
    view.Config(config),
    view.OnDismissed(() => onDismiss()),
    view.OnConfirmed(() => onConfirm()),
    ...(onClosed ? [view.OnClosed(() => onClosed())] : []),
  ]);
};
