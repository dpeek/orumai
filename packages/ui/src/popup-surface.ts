import * as stylex from "@stylexjs/stylex";
import { controls } from "./tokens.stylex.ts";

const motionAllowed = "@media (prefers-reduced-motion: no-preference)";

const styles = stylex.create({
  surface: {
    borderColor: controls.border,
    borderStyle: "solid",
    borderWidth: 1,
    borderRadius: controls.radius,
    backgroundColor: controls.popover,
    color: controls.foreground,
    boxShadow: "0 4px 12px rgb(0 0 0 / 15%)",
  },
  entrance: {
    opacity: {
      [motionAllowed]: { ":is([data-open][data-starting-style])": 0 },
    },
    translate: {
      [motionAllowed]: {
        ':is([data-open][data-starting-style][data-side="bottom"])': "0 -4px",
        ':is([data-open][data-starting-style][data-side="top"])': "0 4px",
        ':is([data-open][data-starting-style][data-side="right"])': "-4px 0",
        ':is([data-open][data-starting-style][data-side="left"])': "4px 0",
      },
    },
    transitionProperty: "opacity, translate",
    transitionDuration: {
      [motionAllowed]: {
        ":is([data-open]):not([data-starting-style])": "120ms",
      },
    },
    transitionTimingFunction: "ease-out",
  },
});

export const popupSurfaceClassName =
  stylex.props(styles.surface).className ?? "";
export const popupEntranceClassName =
  stylex.props(styles.entrance).className ?? "";
