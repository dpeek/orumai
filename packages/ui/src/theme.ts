import * as stylex from "@stylexjs/stylex";
import { alertColors, brand, controls } from "./tokens.stylex.ts";

// Apply the default variable groups again so their aliases resolve locally.
const alertTheme = stylex.createTheme(alertColors, {});
const brandTheme = stylex.createTheme(brand, {});
const controlTheme = stylex.createTheme(controls, {});

export const themeBoundaryClassName =
  stylex.props(alertTheme, brandTheme, controlTheme).className ?? "";
