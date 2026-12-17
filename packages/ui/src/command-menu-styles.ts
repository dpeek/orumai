// Adapted from CreaseUI's StyleX Command (MIT), revision b11a974af28917ae6fea67cbf9ade89d8a3c464c.
import * as stylex from "@stylexjs/stylex";
import { Schema } from "effect";
import { controls, dialogDimensions } from "./tokens.stylex.ts";

const dialogInnerRadius = `calc(${dialogDimensions.radius} - ${dialogDimensions.borderWidth})`;

export const commandMenuStyles = stylex.create({
  root: { display: "block" },
  palette: {
    display: "grid",
    gridTemplateRows: "auto auto minmax(0, 1fr)",
    blockSize: "min(20rem, calc(100dvh - 4rem))",
  },
  search: {
    display: "flex",
    alignItems: "center",
    gap: "0.625rem",
    paddingInline: "1rem",
    borderBlockEndWidth: 1,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: `color-mix(in srgb, ${controls.border} 65%, transparent)`,
    color: controls.mutedForeground,
  },
  searchAtTop: {
    borderStartStartRadius: dialogInnerRadius,
    borderStartEndRadius: dialogInnerRadius,
  },
  icon: { display: "flex", flexShrink: 0 },
  input: {
    flex: 1,
    minInlineSize: 0,
    padding: "0.875rem 0",
    borderStyle: "none",
    backgroundColor: "transparent",
    color: controls.foreground,
    fontFamily: "inherit",
    fontSize: "1rem",
    lineHeight: 1.5,
    outlineStyle: "none",
    "::placeholder": { color: controls.mutedForeground },
  },
  list: {
    padding: { ":not(:empty)": "0.375rem 0.5rem" },
    overflowY: "auto",
    overscrollBehavior: "contain",
  },
  label: { flex: 1, minInlineSize: 0, overflowWrap: "anywhere" },
  detail: { color: controls.mutedForeground, fontSize: "0.8125rem" },
  item: {
    display: "flex",
    alignItems: "center",
    boxSizing: "border-box",
    minBlockSize: { default: null, "@media (pointer: coarse)": "2.75rem" },
    gap: "0.625rem",
    padding: "0.5rem",
    borderRadius: controls.radius,
    backgroundColor: { ":is([data-highlighted])": controls.hover },
    cursor: "pointer",
  },
  empty: {
    padding: { ":not(:empty)": "0.75rem" },
    color: controls.mutedForeground,
    textAlign: "center",
  },
});

export const matchesCommand = (query: string, label: string) => {
  const text = label.toLowerCase();
  let index = 0;
  for (const letter of query.trim().toLowerCase()) {
    index = text.indexOf(letter, index);
    if (index === -1) return false;
    index++;
  }
  return true;
};

export const CommandItem = Schema.Struct({
  value: Schema.String,
  label: Schema.String,
  group: Schema.optionalKey(Schema.String),
  detail: Schema.optionalKey(Schema.String),
  iconPaths: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type CommandItem = typeof CommandItem.Type;
