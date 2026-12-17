import * as stylex from "@stylexjs/stylex";
import { controls } from "./tokens.stylex.ts";

const popupListPadding = "0.25rem";
const popupListFontSize = "0.875rem";
const itemMinBlockSize = "2rem";

export const popupListStyles = stylex.create({
  inset: { padding: popupListPadding },
  heading: {
    padding: "0.25rem 0.5rem",
    color: `color-mix(in srgb, ${controls.mutedForeground} 92%, ${controls.popover})`,
    fontSize: "0.75rem",
    fontWeight: 400,
  },
  item: {
    minBlockSize: itemMinBlockSize,
    paddingInline: "0.5rem",
    // Subtract the inset and the shared panel's 1px border.
    borderRadius: `max(0px, calc(${controls.radius} - ${popupListPadding} - 1px))`,
    fontSize: popupListFontSize,
    cursor: "pointer",
  },
  touchItem: {
    minBlockSize: {
      default: itemMinBlockSize,
      "@media (pointer: coarse)": "2.75rem",
    },
  },
  separator: {
    blockSize: 1,
    marginBlock: "0.25rem",
    marginInline: `-${popupListPadding}`,
    backgroundColor: controls.border,
  },
});

export const popupSearchStyles = stylex.create({
  search: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    alignItems: "center",
    gap: "0.5rem",
    boxSizing: "border-box",
    minBlockSize: {
      default: "2.25rem",
      "@media (any-pointer: coarse)": "calc(2.75rem + 1px)",
    },
    marginInline: `-${popupListPadding}`,
    marginBlockStart: `-${popupListPadding}`,
    marginBlockEnd: popupListPadding,
    borderStartStartRadius: `calc(${controls.radius} - 1px)`,
    borderStartEndRadius: `calc(${controls.radius} - 1px)`,
    paddingInlineStart: `calc(${popupListPadding} + 0.5rem)`,
    paddingInlineEnd: "0.5rem",
    borderBlockEndStyle: "solid",
    borderBlockEndWidth: 1,
    borderBlockEndColor: controls.border,
    color: controls.mutedForeground,
  },
  searchWithClear: { gridTemplateColumns: "auto minmax(0, 1fr) auto" },
  searchIcon: { gridArea: "1 / 1" },
  searchMeasure: {
    gridArea: "1 / 2",
    visibility: "hidden",
    overflow: "hidden",
    whiteSpace: "nowrap",
    fontSize: popupListFontSize,
    lineHeight: "1.25rem",
  },
  searchInput: {
    gridArea: "1 / 2",
    inlineSize: 0,
    minInlineSize: "100%",
    boxSizing: "border-box",
    padding: "0.375rem 0",
    borderStyle: "none",
    outlineStyle: "none",
    backgroundColor: "transparent",
    color: controls.foreground,
    fontFamily: "inherit",
    fontSize: popupListFontSize,
    lineHeight: "1.25rem",
    "::placeholder": {
      color: `color-mix(in srgb, ${controls.mutedForeground} 86%, ${controls.popover})`,
      opacity: 1,
    },
    userSelect: "text",
  },
});
