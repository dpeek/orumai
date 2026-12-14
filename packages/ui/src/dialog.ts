import { Dialog } from "@foldkit/ui";
import * as stylex from "@stylexjs/stylex";
import type { ChildAttribute, Html, HtmlBuilder } from "foldkit/html";
import { buttonClassName } from "./button.ts";
import { dialogStyles } from "./dialog-surface.ts";
import { outlineIcon } from "./icons.ts";
import { controls } from "./tokens.stylex.ts";

export const { Model, Message, init, open, close, update } = Dialog;

const styles = stylex.create({
  root: {
    display: { default: "none", ":is([open])": "flex" },
    alignItems: "center",
    justifyContent: "center",
    margin: 0,
    overflow: "hidden",
    color: controls.foreground,
  },
  overlay: {
    position: "absolute",
    inset: 0,
    backgroundColor: "rgb(0 0 0 / 65%)",
  },
  panel: {
    position: "relative",
    display: "grid",
    gap: "1rem",
  },
  wide: { inlineSize: "min(36rem, calc(100% - 2rem))" },
  extraWide: { inlineSize: "min(50rem, calc(100% - 2rem))" },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "0.5rem",
  },
  headerActions: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    gap: "0.25rem",
  },
});

export const footer = <ParentMessage>(
  children: ReadonlyArray<Html>,
  h: HtmlBuilder<ParentMessage>,
): Html =>
  h.div(
    [
      h.DataAttribute("slot", "dialog-footer"),
      h.Class(stylex.props(dialogStyles.footer).className ?? ""),
    ],
    [...children],
  );

// Crease's centered dialog layout on the installed Foldkit Dialog primitive.
export const view = <ParentMessage>(
  props: Readonly<{
    model: typeof Model.Type;
    title: string;
    content: (initialFocus: ReadonlyArray<ChildAttribute>) => Html;
    size?: "wide" | "extra-wide";
    padded?: boolean;
    showHeader?: boolean;
    showCloseButton?: boolean;
    headerActions?: ReadonlyArray<Html>;
    toParentMessage: (message: typeof Message.Type) => ParentMessage;
  }>,
  h: HtmlBuilder<ParentMessage>,
): Html => {
  return h.submodel({
    slotId: props.model.id,
    model: props.model,
    view: Dialog.view,
    viewInputs: {
      toView: ({
        dialog,
        backdrop,
        panel,
        title,
        closeButton,
        initialFocus,
        isVisible,
      }) => {
        const actions = [...(props.headerActions ?? [])];
        if (
          isVisible &&
          props.showHeader !== false &&
          props.showCloseButton !== false
        )
          actions.push(
            h.button(
              [
                ...closeButton,
                h.AriaLabel("Close"),
                h.DataAttribute("slot", "dialog-close"),
                h.Class(
                  buttonClassName({
                    variant: "ghost",
                    size: "icon",
                  }),
                ),
              ],
              [outlineIcon(h, ["M6 6l12 12M6 18L18 6"])],
            ),
          );
        return h.dialog(
          [...dialog, h.Class(stylex.props(styles.root).className ?? "")],
          isVisible
            ? [
                h.div(
                  [
                    ...backdrop,
                    h.DataAttribute("slot", "dialog-overlay"),
                    h.Class(stylex.props(styles.overlay).className ?? ""),
                  ],
                  [],
                ),
                h.div(
                  [
                    ...panel,
                    h.DataAttribute("slot", "dialog-content"),
                    h.Class(
                      stylex.props(
                        styles.panel,
                        dialogStyles.surface,
                        props.size === "wide" && styles.wide,
                        props.size === "extra-wide" && styles.extraWide,
                        props.padded !== false && dialogStyles.padding,
                      ).className ?? "",
                    ),
                  ],
                  [
                    props.showHeader === false
                      ? h.span([...title, h.Hidden(true)], [props.title])
                      : h.header(
                          [
                            h.DataAttribute("slot", "dialog-header"),
                            h.Class(
                              stylex.props(styles.header).className ?? "",
                            ),
                          ],
                          [
                            h.h2(
                              [
                                ...title,
                                h.DataAttribute("slot", "dialog-title"),
                                h.Class(
                                  stylex.props(dialogStyles.title).className ??
                                    "",
                                ),
                              ],
                              [props.title],
                            ),
                            ...(actions.length
                              ? [
                                  h.div(
                                    [
                                      h.DataAttribute(
                                        "slot",
                                        "dialog-header-actions",
                                      ),
                                      h.Class(
                                        stylex.props(styles.headerActions)
                                          .className ?? "",
                                      ),
                                    ],
                                    actions,
                                  ),
                                ]
                              : []),
                          ],
                        ),
                    props.content(initialFocus),
                  ],
                ),
              ]
            : [],
        );
      },
    },
    toParentMessage: props.toParentMessage,
  });
};
