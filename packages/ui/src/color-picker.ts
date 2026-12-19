// Adapts CreaseUI's Without Alpha example to Orumai's Effect UI and StyleX.
import * as stylex from "@stylexjs/stylex";
import { Effect, Layer, Queue, Schema, Stream } from "effect";
import { Command, Mount, UiSchema, type Component } from "effect/ui";
import { BrowserHost, Html } from "effect/ui/html";
import { CustomElement } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import { effectButton } from "./button.ts";
import {
  clamp,
  colorFormats,
  formatColor,
  parseColor,
  type Hsv,
} from "./color-picker-color.ts";
import { inputClassName } from "./field.ts";
import { focusRingStyles } from "./focus-ring.ts";
import { effectOutlineIcon } from "./icons.ts";
import { buttonId, Panel, panelId, popoverClassNames } from "./popover.ts";
import { controls } from "./tokens.stylex.ts";

const styles = stylex.create({
  content: {
    display: "grid",
    gap: "0.75rem",
    inlineSize: "min(16rem, calc(100vw - 4rem))",
  },
  area: {
    position: "relative",
    blockSize: "11rem",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: controls.border,
    borderRadius: controls.radius,
    touchAction: "none",
    userSelect: "none",
    cursor: "crosshair",
  },
  areaThumb: {
    position: "absolute",
    transform: "translate(-50%, -50%)",
    pointerEvents: "none",
    inlineSize: "1rem",
    blockSize: "1rem",
    boxSizing: "border-box",
    borderWidth: 2,
    borderStyle: "solid",
    borderColor: "white",
    borderRadius: "50%",
    boxShadow: "0 1px 3px rgb(0 0 0 / 55%)",
  },
  swatch: {
    inlineSize: "1rem",
    blockSize: "1rem",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: controls.border,
    borderRadius: "0.25rem",
  },
  hueRow: { display: "flex", alignItems: "center", gap: "0.5rem" },
  fields: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    gap: "0.5rem",
  },
  format: {
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: controls.border,
    borderRadius: controls.pillRadius,
    color: controls.foreground,
    backgroundColor: controls.surface,
    paddingInline: "0.375rem",
    font: "inherit",
  },
  hue: {
    appearance: {
      default: "none",
      "::-webkit-slider-thumb": "none",
      "::-moz-range-thumb": "none",
    },
    boxSizing: "border-box",
    flexGrow: 1,
    minInlineSize: 0,
    margin: 0,
    backgroundImage:
      "linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)",
    cursor: "pointer",
    inlineSize: {
      "::-webkit-slider-thumb": "0.875rem",
      "::-moz-range-thumb": "0.875rem",
    },
    blockSize: {
      default: "1rem",
      "::-webkit-slider-thumb": "0.875rem",
      "::-moz-range-thumb": "0.875rem",
    },
    borderRadius: {
      default: controls.pillRadius,
      "::-webkit-slider-thumb": "50%",
      "::-moz-range-thumb": "50%",
    },
    backgroundColor: {
      "::-webkit-slider-thumb": "#fff",
      "::-moz-range-thumb": "#fff",
    },
    borderWidth: {
      default: 1,
      "::-webkit-slider-thumb": 1,
      "::-moz-range-thumb": 1,
    },
    borderStyle: {
      default: "solid",
      "::-webkit-slider-thumb": "solid",
      "::-moz-range-thumb": "solid",
    },
    borderColor: {
      default: controls.border,
      "::-webkit-slider-thumb": "#666",
      "::-moz-range-thumb": "#666",
    },
  },
});

const Format = Schema.Literals(colorFormats);
const isFormat = Schema.is(Format);
const Model = Schema.Struct({
  color: Schema.Struct({
    h: Schema.Number,
    s: Schema.Number,
    v: Schema.Number,
  }),
  format: Format,
  draft: Schema.String,
  open: Schema.Boolean,
});
type Model = typeof Model.Type;

const Message = UiSchema.TaggedEnum({
  ChangedOpen: { open: Schema.Boolean },
  MovedArea: { s: Schema.Number, v: Schema.Number },
  NudgedArea: { s: Schema.Number, v: Schema.Number },
  ChangedHue: { h: Schema.Number },
  ChangedFormat: { format: Format },
  ChangedInput: { text: Schema.String },
  CommittedInput: {},
  PickedFromScreen: {},
  FinishedScreenPick: { value: Schema.NullOr(Schema.String) },
});

const Events = UiSchema.TaggedEnum({
  Changed: { color: Schema.String },
});

const element = CustomElement.define({
  tag: "orumai-color-picker",
  properties: {
    pickerId: Schema.String,
    defaultValue: Schema.String,
    label: Schema.String,
    disabled: Schema.Boolean,
  },
  events: { changed: Events.cases.Changed },
});

type EyeDropperConstructor = new () => { open(): Promise<{ sRGBHex: string }> };
const eyeDropper = () =>
  typeof window === "undefined"
    ? undefined
    : (window as Window & { EyeDropper?: EyeDropperConstructor }).EyeDropper;

const PickColor = Command.make("PickOpaqueColorFromScreen", { args: {} }, () =>
  Effect.promise(async () => {
    try {
      const Picker = eyeDropper();
      const result = Picker ? await new Picker().open() : null;
      return Message.FinishedScreenPick({ value: result?.sRGBHex ?? null });
    } catch {
      return Message.FinishedScreenPick({ value: null });
    }
  }),
);

const SetColorArea = Mount.makeStream(
  "SetOpaqueColorArea",
  {},
  (element: HTMLDivElement) =>
    Stream.callback<typeof Message.cases.MovedArea.Type>((queue) =>
      Effect.gen(function* () {
        const send = ({ clientX, clientY }: PointerEvent) => {
          if (element.getAttribute("aria-disabled") === "true") return;
          const rect = element.getBoundingClientRect();
          if (!rect.width || !rect.height) return;
          Queue.offerUnsafe(
            queue,
            Message.MovedArea({
              s: clamp((clientX - rect.left) / rect.width),
              v: clamp(1 - (clientY - rect.top) / rect.height),
            }),
          );
        };
        const start = (event: PointerEvent) => {
          if (
            !event.isPrimary ||
            event.button !== 0 ||
            element.getAttribute("aria-disabled") === "true"
          )
            return;
          event.preventDefault();
          element.focus({ preventScroll: true });
          element.setPointerCapture(event.pointerId);
          send(event);
        };
        const move = (event: PointerEvent) => {
          if (element.hasPointerCapture(event.pointerId)) send(event);
        };
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            element.addEventListener("pointerdown", start);
            element.addEventListener("pointermove", move);
            element.addEventListener("pointerup", move);
          }),
          () =>
            Effect.sync(() => {
              element.removeEventListener("pointerdown", start);
              element.removeEventListener("pointermove", move);
              element.removeEventListener("pointerup", move);
            }),
        );
        return yield* Effect.never;
      }),
    ),
);

const changeColor = (
  $: Component.Step<Model, typeof Message.Type, typeof Events.Type>,
  color: Hsv,
  draft = formatColor(color, $.model.format),
) => {
  const step = $.evolve({ color, draft });
  const hex = formatColor(color, "hex");
  return hex === formatColor($.model.color, "hex")
    ? step
    : step.emit(Events.Changed({ color: hex }));
};

const areaKeys: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowDown: [0, -1],
  ArrowUp: [0, 1],
};

export const ColorPicker = Html.component({
  name: "OrumaiColorPicker",
  props: Schema.Struct(element.properties),
  model: Model,
  message: Message,
  events: Events,
}).make({
  init: ({ props }) => {
    const color = parseColor(props.defaultValue) ?? { h: 0, s: 0, v: 0 };
    return {
      color,
      format: "hex",
      draft: formatColor(color, "hex"),
      open: false,
    };
  },
  update: {
    ChangedOpen: ($, { open }) =>
      $.evolve({ open, draft: formatColor($.model.color, $.model.format) }),
    MovedArea: ($, { s, v }) => changeColor($, { ...$.model.color, s, v }),
    NudgedArea: ($, { s, v }) =>
      changeColor($, {
        ...$.model.color,
        s: clamp($.model.color.s + s),
        v: clamp($.model.color.v + v),
      }),
    ChangedHue: ($, { h }) => changeColor($, { ...$.model.color, h }),
    ChangedFormat: ($, { format }) =>
      $.evolve({ format, draft: formatColor($.model.color, format) }),
    ChangedInput: ($, { text }) =>
      changeColor($, parseColor(text) ?? $.model.color, text),
    CommittedInput: ($) =>
      $.evolve({ draft: formatColor($.model.color, $.model.format) }),
    PickedFromScreen: ($) => $.run(PickColor.make({})),
    FinishedScreenPick: ($, { value }) =>
      changeColor($, (value && parseColor(value)) || $.model.color),
  },
  view: (h, model) => {
    const { pickerId, label, disabled } = h.props;
    const {
      open,
      format,
      draft,
      color: { h: hue, s, v },
    } = model;
    const anchorId = buttonId(pickerId);
    const popupId = panelId(pickerId);
    const color = formatColor(model.color, "hex");
    const saturation = Math.round(s * 100);
    const brightness = Math.round(v * 100);
    return h.div.class(popoverClassNames.root).children(
      effectButton(h, {
        variant: "ghost",
        size: "icon-sm",
        onPress: Message.ChangedOpen({ open: !open }),
      })
        .disabled(disabled)
        .class(popoverClassNames.trigger)
        .attrs({
          id: anchorId,
          title: label,
          "aria-label": label,
          "aria-haspopup": "dialog",
          "aria-controls": popupId,
          "aria-expanded": open ? "true" : "false",
          "data-popup-open": open ? "" : undefined,
        })
        .children(
          h.span
            .class(stylex.props(styles.swatch).className ?? "")
            .attrs({
              "aria-hidden": "true",
              "data-slot": "color-picker-swatch",
            })
            .style({ backgroundColor: color }),
        ),
      Panel(h, {
        props: {
          panelId: popupId,
          contentId: "",
          anchorId,
          label,
          labelledBy: "",
          open,
          placement: "bottom-end",
          topLayer: true,
          backdrop: true,
          panelClassName: "",
          compact: false,
          focusSelector: "",
          focusPanel: false,
          sideOffset: 4,
        },
        onEmit: { CloseRequested: () => Message.ChangedOpen({ open: false }) },
        slots: {
          content: h.div
            .class(stylex.props(styles.content).className ?? "")
            .children(
              h.div
                .class(
                  stylex.props(styles.area, focusRingStyles.control)
                    .className ?? "",
                )
                .attrs({
                  "data-slot": "color-picker-area",
                  dir: "ltr",
                  role: "slider",
                  tabindex: disabled ? "-1" : "0",
                  "aria-label": "Saturation and brightness",
                  "aria-disabled": disabled ? "true" : "false",
                  "aria-valuemin": "0",
                  "aria-valuemax": "100",
                  "aria-valuenow": String(saturation),
                  "aria-valuetext": `${saturation}% saturation, ${brightness}% brightness`,
                })
                .style({
                  backgroundColor: `hsl(${hue}, 100%, 50%)`,
                  backgroundImage:
                    "linear-gradient(to top, black, transparent), linear-gradient(to right, white, transparent)",
                })
                .onMount(SetColorArea({}))
                .on(
                  "keydown",
                  ({ key, alt, ctrl, meta, shift }) => {
                    const delta = areaKeys[key];
                    if (!delta || disabled || alt || ctrl || meta)
                      return undefined;
                    const step = shift ? 0.1 : 0.01;
                    return Message.NudgedArea({
                      s: delta[0] * step,
                      v: delta[1] * step,
                    });
                  },
                  { preventDefault: true },
                )
                .children(
                  h.span
                    .class(stylex.props(styles.areaThumb).className ?? "")
                    .attr("aria-hidden", "true")
                    .style({
                      left: `${s * 100}%`,
                      top: `${(1 - v) * 100}%`,
                      backgroundColor: color,
                    }),
                ),
              h.div.class(stylex.props(styles.hueRow).className ?? "").children(
                eyeDropper() &&
                  effectButton(h, {
                    variant: "outline",
                    size: "icon-sm",
                    onPress: Message.PickedFromScreen(),
                  })
                    .disabled(disabled)
                    .attr("aria-label", "Pick a colour from the screen")
                    .children(
                      effectOutlineIcon(h, [
                        "m14 6 4 4m-6-2 4 4M4 20l1-5L17 3a2.1 2.1 0 0 1 3 3L8 18z",
                      ]),
                    ),
                h.input
                  .class(
                    stylex.props(styles.hue, focusRingStyles.control)
                      .className ?? "",
                  )
                  .attrs({
                    type: "range",
                    min: "0",
                    max: "360",
                    step: "1",
                    "aria-label": "Hue",
                    dir: "ltr",
                    "data-slot": "color-picker-hue",
                  })
                  .value(String(Math.round(hue)))
                  .disabled(disabled)
                  .on("input", ({ value }) =>
                    Message.ChangedHue({ h: Number(value) }),
                  ),
              ),
              h.div.class(stylex.props(styles.fields).className ?? "").children(
                h.select
                  .class(
                    stylex.props(styles.format, focusRingStyles.control)
                      .className ?? "",
                  )
                  .attr("aria-label", "Colour format")
                  .value(format)
                  .disabled(disabled)
                  .on("change", ({ value }) =>
                    Message.ChangedFormat({
                      format: isFormat(value) ? value : "hex",
                    }),
                  )
                  .children(
                    colorFormats.map((value) =>
                      h.option
                        .key(value)
                        .attr("value", value)
                        .children(value.toUpperCase()),
                    ),
                  ),
                h.input
                  .class(inputClassName)
                  .attrs({
                    type: "text",
                    "aria-label": "Colour value",
                    "data-slot": "input",
                    spellcheck: "false",
                    autocomplete: "off",
                  })
                  .value(draft)
                  .disabled(disabled)
                  .on("input", ({ value }) =>
                    Message.ChangedInput({ text: value }),
                  )
                  .on("blur", Message.CommittedInput())
                  .on(
                    "keydown",
                    ({ key, composing }) =>
                      key === "Enter" && !composing
                        ? Message.CommittedInput()
                        : undefined,
                    { preventDefault: true },
                  ),
              ),
            ),
        },
      }),
    );
  },
});

export const registerColorPicker = () => {
  if (customElements.get(element.tag)) return;
  BrowserHost.defineElement(element.tag, ColorPicker, {
    props: {
      pickerId: "",
      defaultValue: "#000000",
      label: "",
      disabled: false,
    },
  }).pipe(Layer.launch, Effect.runFork);
};

export const colorPicker = <Message>(
  props: {
    id: string;
    defaultValue: string;
    label: string;
    disabled: boolean;
    onChange: (color: string) => Message;
  },
  h: HtmlBuilder<Message>,
) => {
  const picker = element.withMessage(h);
  return picker([
    picker.PickerId(props.id),
    picker.DefaultValue(props.defaultValue),
    picker.Label(props.label),
    picker.Disabled(props.disabled),
    picker.OnChanged(({ color }) => props.onChange(color)),
  ]);
};
