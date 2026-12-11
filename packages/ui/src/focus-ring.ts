import * as stylex from "@stylexjs/stylex";
import { controls } from "./tokens.stylex.ts";

const keyboardFocus = ":focus-visible";
const keyboardFocusWithin = ":has(> :focus-visible)";
const forcedColors = "@media (forced-colors: active)";
const outline = `1px solid ${controls.focusAccent}`;

export const focusRingStyles = stylex.create({
  control: {
    outline: {
      [keyboardFocus]: outline,
      [forcedColors]: { [keyboardFocus]: "2px solid Highlight" },
    },
    outlineOffset: { [keyboardFocus]: 0 },
  },
  inset: {
    outline: {
      [keyboardFocus]: outline,
      [forcedColors]: { [keyboardFocus]: "2px solid Highlight" },
    },
    outlineOffset: { [keyboardFocus]: -1 },
  },
  within: {
    outline: {
      [keyboardFocusWithin]: outline,
      [forcedColors]: { [keyboardFocusWithin]: "2px solid Highlight" },
    },
    outlineOffset: { [keyboardFocusWithin]: -1 },
  },
  activeDescendant: {
    outline: {
      [stylex.when.ancestor(":focus-visible")]: outline,
      [forcedColors]: {
        [stylex.when.ancestor(":focus-visible")]: "2px solid Highlight",
      },
    },
    outlineOffset: { [stylex.when.ancestor(":focus-visible")]: -1 },
  },
});

export const focusRingClassName =
  stylex.props(focusRingStyles.control).className ?? "";
export const insetFocusRingClassName =
  stylex.props(focusRingStyles.inset).className ?? "";
