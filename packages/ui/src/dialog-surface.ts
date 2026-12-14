import * as stylex from "@stylexjs/stylex";
import { controls } from "./tokens.stylex.ts";

export const dialogStyles = stylex.create({
  surface: {
    boxSizing: "border-box",
    inlineSize: "min(32rem, calc(100% - 2rem))",
    maxBlockSize: "calc(100dvh - 2rem)",
    overflow: "auto",
    overscrollBehavior: "contain",
    borderStyle: "solid",
    borderWidth: 1,
    borderColor: controls.border,
    borderRadius: "0.75rem",
    backgroundColor: controls.card,
    color: controls.foreground,
    boxShadow: "0 10px 24px rgb(0 0 0 / 20%)",
  },
  padding: { padding: "clamp(1rem, 4vw, 1.5rem)" },
  alertHeader: {
    display: "grid",
    gap: "0.375rem",
    textAlign: { default: "center", "@media (min-width: 40rem)": "start" },
  },
  description: {
    margin: 0,
    color: controls.mutedForeground,
    fontSize: "0.875rem",
    lineHeight: 1.5,
    overflowWrap: "anywhere",
  },
  title: {
    minInlineSize: 0,
    margin: 0,
    overflowWrap: "anywhere",
    fontSize: "1.125rem",
    fontWeight: 600,
    lineHeight: 1.25,
  },
  footer: {
    display: "flex",
    flexDirection: {
      default: "column-reverse",
      "@media (min-width: 40rem)": "row",
    },
    justifyContent: "flex-end",
    gap: "0.5rem",
  },
});
