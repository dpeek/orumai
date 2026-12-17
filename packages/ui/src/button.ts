import * as stylex from "@stylexjs/stylex";
import { View } from "effect/ui";
import { Html as EffectHtml } from "effect/ui/html";
import { Button, type ButtonProps as EffectButtonProps } from "effect/ui/kit";
import type {
  Attribute,
  ChildAttribute,
  Html,
  HtmlBuilder,
} from "foldkit/html";
import { focusRingStyles } from "./focus-ring.ts";
import { spinnerIconPath, spinnerRotationClassName } from "./spinner.ts";
import { controls } from "./tokens.stylex.ts";

const styles = stylex.create({
  base: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    boxSizing: "border-box",
    minBlockSize: "2.75rem",
    paddingBlock: "0.5rem",
    paddingInline: "0.875rem",
    borderStyle: "solid",
    borderWidth: 1,
    borderRadius: controls.pillRadius,
    fontFamily: "inherit",
    fontSize: "0.9375rem",
    fontWeight: 600,
    lineHeight: 1.3,
    cursor: {
      default: "pointer",
      ':is(:disabled, [aria-disabled="true"])': "default",
    },
  },
  primary: {
    borderColor: "transparent",
    backgroundColor: {
      default: controls.primary,
      "@media (hover: hover)": {
        ':hover:not(:disabled, [aria-disabled="true"])': controls.primaryHover,
      },
    },
    color: controls.onPrimary,
    opacity: { default: 1, ':is(:disabled, [aria-disabled="true"])': 0.55 },
  },
  destructive: {
    borderColor: "transparent",
    backgroundColor: {
      default: controls.destructive,
      "@media (hover: hover)": {
        ':hover:not(:disabled, [aria-disabled="true"])':
          controls.destructiveHover,
      },
    },
    color: controls.onDestructive,
    opacity: { default: 1, ':is(:disabled, [aria-disabled="true"])': 0.55 },
  },
  outline: {
    borderColor: controls.border,
    backgroundColor: {
      default: controls.surface,
      "@media (hover: hover)": {
        ':hover:not(:disabled, [aria-disabled="true"])': controls.hover,
      },
    },
    color: {
      default: controls.foreground,
      ':is(:disabled, [aria-disabled="true"])': controls.mutedForeground,
    },
  },
  ghost: {
    borderColor: "transparent",
    backgroundColor: {
      default: "transparent",
      "@media (hover: hover)": {
        ':hover:not(:disabled, [aria-disabled="true"])': controls.hover,
      },
    },
    color: controls.mutedForeground,
    opacity: { default: 1, ':is(:disabled, [aria-disabled="true"])': 0.55 },
  },
  subtle: {
    borderColor: "transparent",
    backgroundColor: {
      default: controls.hover,
      ":hover:not(:disabled)": controls.selected,
    },
    color: controls.foreground,
    fontWeight: 500,
  },
  quiet: {
    borderColor: "transparent",
    textDecoration: "none",
    backgroundColor: {
      default: "transparent",
      "@media (hover: hover)": {
        ':hover:not(:disabled, [aria-disabled="true"], [aria-current="page"], [aria-pressed="true"])':
          controls.hover,
      },
      ':is([aria-current="page"], [aria-pressed="true"])': controls.selected,
    },
    color: {
      default: controls.mutedForeground,
      ':is([aria-current="page"], [aria-pressed="true"])': controls.foreground,
    },
    fontWeight: {
      default: 500,
      ':is([aria-current="page"], [aria-pressed="true"])': 600,
    },
    opacity: { default: 1, ':is(:disabled, [aria-disabled="true"])': 0.55 },
  },
  sm: {
    minBlockSize: "2rem",
    gap: "0.25rem",
    paddingBlock: "0.25rem",
    paddingInline: "0.625rem",
    fontSize: "0.875rem",
    lineHeight: "1.25rem",
  },
  smallTouchTarget: {
    minBlockSize: { default: "2rem", "@media (pointer: coarse)": "2.75rem" },
    minInlineSize: { "@media (pointer: coarse)": "2.75rem" },
  },
  icon: {
    inlineSize: "2.75rem",
    flexShrink: 0,
    padding: 0,
  },
  "icon-sm": {
    inlineSize: "2rem",
    minBlockSize: "2rem",
    flexShrink: 0,
    paddingBlock: 0,
    paddingInline: 0,
  },
  "icon-xs": {
    inlineSize: {
      default: "1.5rem",
      "@media (any-pointer: coarse)": "2.75rem",
    },
    minBlockSize: {
      default: "1.5rem",
      "@media (any-pointer: coarse)": "2.75rem",
    },
    flexShrink: 0,
    paddingBlock: 0,
    paddingInline: 0,
  },
  withIcon: { display: "inline-flex", alignItems: "center", gap: "0.375rem" },
  graphic: { flexShrink: 0 },
});

type ButtonProps<Message> = Readonly<{
  children: ReadonlyArray<Html | string>;
  ariaLabel?: string;
  dialogId?: string;
  variant?:
    "primary" | "destructive" | "outline" | "ghost" | "quiet" | "subtle";
  size?: "sm" | "icon" | "icon-sm" | "icon-xs";
  type?: "button" | "submit";
  disabled?: boolean;
  loading?: boolean;
  iconPaths?: readonly string[];
  iconPosition?: "start" | "end";
  /** Keeps a disabled action in the tab order while it reports progress. */
  focusableWhenDisabled?: boolean;
  onClick?: Message;
  attributes?: ReadonlyArray<Attribute<Message> | ChildAttribute>;
}>;

export const buttonClassName = (
  props: Pick<ButtonProps<never>, "variant" | "size">,
) =>
  stylex.props(
    styles.base,
    focusRingStyles.control,
    styles[props.variant ?? "primary"],
    props.size && styles[props.size],
    (props.variant === "quiet" || props.variant === "subtle") &&
      props.size === "sm" &&
      styles.smallTouchTarget,
  ).className ?? "";

export const effectButton = <Message>(
  h: EffectHtml.H<Message>,
  options: Pick<ButtonProps<never>, "variant" | "size"> & {
    props?: EffectButtonProps;
    onPress?: NoInfer<Message>;
  } = {},
) =>
  Button(h, options)
    .class(buttonClassName(options))
    .attr("data-slot", "button");

export const buttonIconClassNames = {
  content: stylex.props(styles.withIcon).className ?? "",
  graphic: stylex.props(styles.graphic).className ?? "",
};

const buttonContent = <Message>(
  h: HtmlBuilder<Message>,
  { children, iconPaths, iconPosition, loading }: ButtonProps<Message>,
) => {
  const paths = loading ? [spinnerIconPath] : iconPaths;
  if (!paths?.length) return children;
  const icon = h.svg(
    [
      h.Class(
        `${buttonIconClassNames.graphic}${loading ? ` ${spinnerRotationClassName}` : ""}`,
      ),
      h.AriaHidden(true),
      h.Width("16"),
      h.Height("16"),
      h.ViewBox("0 0 24 24"),
      h.Fill("none"),
      h.Stroke("currentColor"),
      h.StrokeWidth("2"),
      h.StrokeLinecap("round"),
      h.StrokeLinejoin("round"),
    ],
    paths.map((path) => h.path([h.D(path)], [])),
  );
  if (!children.length) return [icon];
  return [
    h.span(
      [h.Class(buttonIconClassNames.content)],
      iconPosition === "end" ? [...children, icon] : [icon, ...children],
    ),
  ];
};

const native = {
  button: new EffectHtml.Element<
    boolean,
    never,
    EffectHtml.EventsOf<"button">,
    HTMLButtonElement,
    "button"
  >("button"),
};

export const button = <Message>(
  props: ButtonProps<Message>,
  h: HtmlBuilder<Message>,
): Html => {
  const { onClick, loading = false } = props;
  // Effect UI supplies the button behavior. FoldKit still renders the native
  // element and its children with the caller's attributes and message routing.
  const control = View.build(
    Button(native, {
      props: {
        type: props.type,
        disabled: props.disabled || loading,
        focusableWhenDisabled: props.focusableWhenDisabled || loading,
      },
      onPress: onClick === undefined ? undefined : true,
    }),
    [],
  );
  const { type, disabled, ...attributes } = control.attrs;
  const cancelsClick = control.eventOptions.click?.preventDefault === "always";
  return h.button(
    [
      h.Type(type ?? "button"),
      ...Object.entries(attributes).map(([name, value]) =>
        h.Attribute(name, value),
      ),
      ...(onClick !== undefined && control.handlers.click === true
        ? [h.OnClick(onClick)]
        : []),
      ...(props.attributes ?? []),
      // A focusable busy button must have no native submit action, including before hydration.
      ...(cancelsClick ? [h.Type("button")] : []),
      h.Disabled(disabled !== undefined),
      h.DataAttribute("slot", "button"),
      ...(loading ? [h.AriaBusy(true)] : []),
      ...(props.ariaLabel ? [h.AriaLabel(props.ariaLabel)] : []),
      ...(props.dialogId
        ? [h.AriaHasPopup("dialog"), h.AriaControls(props.dialogId)]
        : []),
      h.Class(buttonClassName(props)),
    ],
    buttonContent(h, props),
  );
};
