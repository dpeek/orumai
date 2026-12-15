import * as stylex from "@stylexjs/stylex";

export const dialogDimensions = stylex.defineVars({
  radius: "0.75rem",
  borderWidth: "1px",
});

export const brand = stylex.defineVars({
  mark: "var(--brand-mark)",
});

export const controls = stylex.defineVars({
  primary: "var(--primary)",
  primaryHover: "var(--primary-hover)",
  onPrimary: "var(--on-primary)",
  checkboxFill: "var(--checkbox-fill)",
  checkboxMark: "var(--checkbox-mark)",
  destructive: "var(--destructive)",
  destructiveHover: "var(--destructive-hover)",
  onDestructive: "var(--on-destructive)",
  surface: "var(--surface)",
  card: "var(--card)",
  mutedSurface: "var(--muted-surface)",
  popover: "var(--popover)",
  tooltipKeySurface: "var(--tooltip-key-surface)",
  foreground: "var(--text)",
  mutedForeground: "var(--muted)",
  border: "var(--border)",
  hover: "var(--hover)",
  selected: "var(--selected)",
  focus: "var(--focus)",
  focusAccent: "var(--focus-accent)",
  radius: "var(--control-radius)",
  pillRadius: "var(--control-pill-radius)",
});

export const alertColors = stylex.defineVars({
  info: "var(--alert-info)",
  success: "var(--alert-success)",
  warning: "var(--alert-warning)",
  error: "var(--alert-error)",
});

export const avatarSizes = stylex.defineVars({
  standard: "2.5rem",
});

export const listRows = stylex.defineVars({
  gap: "var(--list-row-gap)",
  paddingBlock: "var(--list-row-padding-block)",
  paddingInline: "var(--list-row-padding-inline)",
});
