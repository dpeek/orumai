import * as stylex from "@stylexjs/stylex";
import { DateTime, Effect, Layer, Schema } from "effect";
import { type Component, Mount, UiSchema } from "effect/ui";
import { BrowserHost, Html as EffectHtml } from "effect/ui/html";
import { Calendar } from "effect/ui/kit";
import { CustomElement } from "foldkit";
import type { Html, HtmlBuilder } from "foldkit/html";
import { buttonClassName } from "./button.ts";
import { focusRingStyles } from "./focus-ring.ts";
import { controls } from "./tokens.stylex.ts";

const styles = stylex.create({
  caption: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    marginBlockEnd: "0.375rem",
  },
  arrows: { display: "flex", alignItems: "center" },
  yearRange: {
    paddingInlineStart: "0.5rem",
    fontSize: "0.875rem",
    fontWeight: 600,
  },
  weekday: {
    paddingBlock: "0.25rem",
    color: controls.mutedForeground,
    textAlign: "center",
    fontSize: "0.6875rem",
    fontWeight: "normal",
  },
  table: {
    inlineSize: "100%",
    tableLayout: "fixed",
    borderCollapse: "separate",
    borderSpacing: "0 0.125rem",
  },
  cell: { padding: 0 },
  visibleWeekCell: {
    backgroundColor: controls.selected,
    borderStartStartRadius: { default: 0, ":first-child": controls.radius },
    borderEndStartRadius: { default: 0, ":first-child": controls.radius },
    borderStartEndRadius: { default: 0, ":last-child": controls.radius },
    borderEndEndRadius: { default: 0, ":last-child": controls.radius },
  },
  periodGrid: { display: "grid", gap: "0.125rem", outlineStyle: "none" },
  periodRow: {
    display: "grid",
    gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
    gap: "0.125rem",
  },
  item: {
    inlineSize: "100%",
    minBlockSize: {
      default: "1.75rem",
      "@media (pointer: coarse)": "2.125rem",
    },
    padding: 0,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: "transparent",
      ":is([data-today])": "currentColor",
    },
    borderRadius: controls.pillRadius,
    backgroundColor: {
      default: "transparent",
      ":is([data-focused], :enabled:hover):not([data-selected])":
        controls.hover,
      ":is([data-selected])": {
        default: controls.primary,
        "@media (hover: hover)": { ":enabled:hover": controls.primaryHover },
      },
    },
    color: {
      default: controls.foreground,
      ":is([data-outside-month], :disabled):not([data-selected])":
        controls.mutedForeground,
      ":is([data-selected])": controls.onPrimary,
    },
    fontFamily: "inherit",
    fontSize: "0.75rem",
    fontWeight: {
      default: "inherit",
      ":is([data-today], [data-selected])": 700,
    },
    fontVariantNumeric: "tabular-nums",
    lineHeight: "inherit",
    cursor: "pointer",
  },
  gridFocus: {
    borderRadius: { ":focus-visible": controls.radius },
  },
});

const DateOnly = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u));
const Stage = Schema.Literals(["days", "months", "years"]);
export const CalendarPickerView = Schema.Struct({
  stage: Stage,
  month: DateOnly,
  periodCursor: DateOnly,
});
type CalendarPickerView = typeof CalendarPickerView.Type;
const SharedView = Schema.NullOr(CalendarPickerView);
const sameView = Schema.toEquivalence(SharedView);
const Events = UiSchema.TaggedEnum({
  Picked: { date: DateOnly },
  Browsed: { view: CalendarPickerView },
  Focused: {},
});
const calendarElement = CustomElement.define({
  tag: "orumai-calendar-picker",
  properties: {
    pickerId: Schema.String,
    selectedDate: Schema.NullOr(DateOnly),
    today: DateOnly,
    visibleWeekStart: Schema.NullOr(DateOnly),
    selectionRevision: Schema.Int,
    disabled: Schema.Boolean,
    sharedView: SharedView,
    focusOnMount: Schema.Boolean,
  },
  events: {
    picked: Events.cases.Picked,
    browsed: Events.cases.Browsed,
    focused: Events.cases.Focused,
  },
});

const Model = Schema.Struct({
  view: CalendarPickerView,
  focusGridOnMount: Schema.Boolean,
});
type Model = typeof Model.Type;

const Message = UiSchema.TaggedEnum({
  ChangedInputs: {},
  PickedDay: { date: Schema.DateTimeUtc },
  BrowsedMonth: { month: Schema.DateTimeUtc },
  OpenedPeriods: { stage: Stage },
  MovedPeriod: { offset: Schema.Int },
  PickedPeriod: { month: Schema.DateTimeUtc },
  FocusedGrid: {},
});

const fromDateOnly = (value: string) =>
  DateTime.makeUnsafe(`${value}T00:00:00Z`);
const min = fromDateOnly("0000-01-01");
const max = fromDateOnly("9999-12-31");
const lastMonth = fromDateOnly("9999-12-01");
const yearPageSize = 12;
const periodColumns = 3;

export const calendarPickerView = (date: string): CalendarPickerView => {
  const month = `${date.slice(0, 7)}-01`;
  return { month, periodCursor: month, stage: "days" };
};

const Props = Schema.Struct(calendarElement.properties);
const viewFromProps = ({
  sharedView,
  selectedDate,
  today,
}: typeof Props.Type) =>
  sharedView ?? calendarPickerView(selectedDate ?? today);

const browse = (
  $: Component.Step<Model, typeof Message.Type, typeof Events.Type>,
  view: CalendarPickerView,
  focusGridOnMount = false,
) => $.evolve({ view, focusGridOnMount }).emit(Events.Browsed({ view }));

const FocusGrid = Mount.make(
  "FocusCalendarPickerGrid",
  { args: { dayGrid: Schema.Boolean } },
  (node: HTMLElement, { dayGrid }) =>
    Effect.sync(() => {
      const target = dayGrid
        ? node.querySelector<HTMLButtonElement>('button[tabindex="0"]')
        : node;
      target?.focus({ preventScroll: true });
      return Message.FocusedGrid();
    }),
);

const calendarButton = buttonClassName({ variant: "ghost", size: "icon-sm" });
const headingButton = buttonClassName({ variant: "ghost", size: "sm" });
const previousPath = "m15 18-6-6 6-6";
const nextPath = "m9 18 6-6-6-6";
const monthNames = {
  long: new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" }),
  short: new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" }),
};
const monthName = (date: DateTime.Utc, format: keyof typeof monthNames) =>
  DateTime.formatIntl(date, monthNames[format]);

const anchor = (month: DateTime.Utc, stage: "months" | "years") => {
  const { year, month: monthNumber } = DateTime.toPartsUtc(month);
  const firstYear = Math.floor(year / yearPageSize) * yearPageSize;
  const range = `${firstYear}–${Math.min(firstYear + yearPageSize - 1, 9999)}`;
  return stage === "months"
    ? {
        title: String(year),
        label: `Month picker, ${year}`,
        active: monthNumber - 1,
        dateAt: (index: number) =>
          DateTime.setPartsUtc(month, { month: index + 1 }),
      }
    : {
        title: range,
        label: `Year picker, ${range}`,
        active: year - firstYear,
        dateAt: (index: number) =>
          DateTime.setPartsUtc(month, { year: firstYear + index }),
      };
};

const periodKey = (key: string) => {
  switch (key) {
    case "ArrowLeft":
      return -1;
    case "ArrowRight":
      return 1;
    case "ArrowUp":
      return -periodColumns;
    case "ArrowDown":
      return periodColumns;
    case "PageUp":
      return -yearPageSize;
    case "PageDown":
      return yearPageSize;
    default:
      return null;
  }
};

export const CalendarPicker = EffectHtml.component({
  name: "OrumaiCalendarPicker",
  props: Props,
  model: Model,
  message: Message,
  events: Events,
}).make({
  init: ({ props }) => ({
    view: viewFromProps(props),
    focusGridOnMount: false,
  }),
  onPropsChange: (props, previous) =>
    props.selectedDate !== previous.selectedDate ||
    props.selectionRevision !== previous.selectionRevision ||
    !sameView(props.sharedView, previous.sharedView)
      ? Message.ChangedInputs()
      : undefined,
  update: {
    ChangedInputs: ({ props, model }) => {
      const view = viewFromProps(props);
      // An echoed local change keeps its pending focus handoff.
      return sameView(view, model.view)
        ? model
        : { view, focusGridOnMount: false };
    },
    PickedDay: ($, { date }) =>
      $.emit(Events.Picked({ date: DateTime.formatIsoDateUtc(date) })),
    BrowsedMonth: ($, { month }) =>
      browse($, {
        ...$.model.view,
        month: DateTime.formatIsoDateUtc(month),
      }),
    OpenedPeriods: ($, { stage }) => {
      const view = $.model.view;
      return browse(
        $,
        {
          ...view,
          stage,
          periodCursor: view.stage === "days" ? view.month : view.periodCursor,
        },
        true,
      );
    },
    MovedPeriod: ($, { offset }) => {
      const view = $.model.view;
      const cursor = DateTime.add(
        fromDateOnly(view.periodCursor),
        view.stage === "years" ? { years: offset } : { months: offset },
      );
      const clamped = DateTime.clamp(cursor, {
        minimum: min,
        maximum: lastMonth,
      });
      return browse($, {
        ...view,
        periodCursor: DateTime.formatIsoDateUtc(clamped),
      });
    },
    PickedPeriod: ($, { month }) =>
      browse(
        $,
        {
          ...calendarPickerView(DateTime.formatIsoDateUtc(month)),
          stage: $.model.view.stage === "years" ? "months" : "days",
        },
        true,
      ),
    FocusedGrid: ($) => {
      const step = $.evolve({ focusGridOnMount: false });
      return $.props.focusOnMount ? step.emit(Events.Focused()) : step;
    },
  },
  view: (h, model) => {
    const { disabled, selectedDate, today, visibleWeekStart, focusOnMount } =
      h.props;
    const { stage, month: shownMonth, periodCursor } = model.view;
    const caption = h.div.class(stylex.props(styles.caption).className ?? "");
    const arrows = h.div.class(stylex.props(styles.arrows).className ?? "");
    const item = h.button.class(
      stylex.props(styles.item, focusRingStyles.inset).className ?? "",
    );
    const chevron = (d: string) =>
      h.svg
        .attrs({
          viewBox: "0 0 24 24",
          width: "16",
          height: "16",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "2",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          "aria-hidden": "true",
        })
        .children(h.path.attr("d", d));
    const step = () =>
      h.button.class(calendarButton).attr("data-slot", "button");
    const heading = () =>
      h.button
        .class(headingButton)
        .attr("data-slot", "button")
        .attr("type", "button")
        .disabled(disabled);

    if (stage === "days")
      return Calendar(h, {
        props: {
          value: selectedDate === null ? null : fromDateOnly(selectedDate),
          month: fromDateOnly(shownMonth),
          today: fromDateOnly(today),
          firstDayOfWeek: 1,
          locale: "en-US",
          min,
          max,
          disabled,
        },
        onEmit: {
          Picked: ({ date }) => Message.PickedDay({ date }),
          RequestedMonth: ({ month }) => Message.BrowsedMonth({ month }),
        },
        view: (parts) => {
          const [month] = parts.months;
          const table = h.table.class(
            stylex.props(
              styles.table,
              styles.gridFocus,
              focusRingStyles.control,
            ).className ?? "",
          );
          return parts.root(h.div.attr("data-slot", "calendar")).children(
            caption.children(
              month
                .heading(heading())
                .attr("aria-label", `${month.title}, switch to month picker`)
                .on("click", Message.OpenedPeriods({ stage: "months" }))
                .children(month.title, chevron("m6 9 6 6 6-6")),
              arrows.children(
                parts.previous(step()).children(chevron(previousPath)),
                parts.next(step()).children(chevron(nextPath)),
              ),
            ),
            month
              .grid(
                focusOnMount || model.focusGridOnMount
                  ? table.onMount(FocusGrid({ dayGrid: true }))
                  : table,
              )
              .children(
                h.thead(
                  h.tr(
                    ...parts.weekdays.map((day, index) =>
                      parts
                        .weekday({
                          element: h.th.class(
                            stylex.props(styles.weekday).className ?? "",
                          ),
                          index,
                        })
                        .children(day.short),
                    ),
                  ),
                ),
                h.tbody(
                  ...month.weeks.map((week) => {
                    const start = DateTime.formatIsoDateUtc(week[0]!);
                    const visibleWeek = start === visibleWeekStart;
                    const cell = h.td.class(
                      stylex.props(
                        styles.cell,
                        visibleWeek && styles.visibleWeekCell,
                      ).className ?? "",
                    );
                    return h.tr
                      .key(start)
                      .attr("data-visible-week", visibleWeek ? "" : undefined)
                      .children(
                        ...week.map((date) =>
                          month.cell({ element: cell, date }).children(
                            month
                              .day({
                                element: item.attr("data-slot", "calendar-day"),
                                date,
                              })
                              .children(
                                String(DateTime.getPartUtc(date, "day")),
                              ),
                          ),
                        ),
                      );
                  }),
                ),
              ),
          );
        },
      });

    const { title, label, active, dateAt } = anchor(
      fromDateOnly(periodCursor),
      stage,
    );
    const viewed = DateTime.toPartsUtc(fromDateOnly(shownMonth));
    const current = DateTime.toPartsUtc(fromDateOnly(today));
    const activePeriod = h.button.class(
      stylex.props(
        styles.item,
        focusRingStyles.inset,
        focusRingStyles.activeDescendant,
      ).className ?? "",
    );
    const gridId = h.props.pickerId;
    return h.div.attr("data-slot", "calendar").children(
      caption.children(
        stage === "months"
          ? heading()
              .attr("aria-label", `${title}, switch to year picker`)
              .on("click", Message.OpenedPeriods({ stage: "years" }))
              .children(title, chevron("m6 9 6 6 6-6"))
          : h.span
              .class(stylex.props(styles.yearRange).className ?? "")
              .children(title),
        stage === "years" &&
          arrows.children(
            step()
              .attr("type", "button")
              .attr("aria-label", "Previous 12 years")
              .disabled(
                disabled || DateTime.getPartUtc(dateAt(0), "year") === 0,
              )
              .on("click", Message.MovedPeriod({ offset: -yearPageSize }))
              .children(chevron(previousPath)),
            step()
              .attr("type", "button")
              .attr("aria-label", "Next 12 years")
              .disabled(
                disabled ||
                  DateTime.getPartUtc(dateAt(yearPageSize - 1), "year") >= 9999,
              )
              .on("click", Message.MovedPeriod({ offset: yearPageSize }))
              .children(chevron(nextPath)),
          ),
      ),
      (model.focusGridOnMount
        ? h.div.onMount(FocusGrid({ dayGrid: false }))
        : h.div
      )
        .key(stage)
        .class(
          stylex.props(stylex.defaultMarker(), styles.periodGrid).className ??
            "",
        )
        .attr("role", "grid")
        .attr("aria-label", label)
        .attr("aria-disabled", disabled ? "true" : undefined)
        .attr("aria-activedescendant", `${gridId}-${stage}-${active}`)
        .attr("tabindex", disabled ? "-1" : "0")
        .on(
          "keydown",
          ({ key, alt, ctrl, meta }) => {
            if (disabled || alt || ctrl || meta) return undefined;
            if (key === "Enter" || key === " ")
              return Message.PickedPeriod({ month: dateAt(active) });
            const offset = periodKey(key);
            return offset === null
              ? undefined
              : Message.MovedPeriod({ offset });
          },
          { preventDefault: true },
        )
        .children(
          ...Array.from({ length: 4 }, (_, row) =>
            h.div
              .class(stylex.props(styles.periodRow).className ?? "")
              .attr("role", "row")
              .children(
                ...Array.from({ length: periodColumns }, (_, column) => {
                  const index = row * periodColumns + column;
                  const date = dateAt(index);
                  const year = DateTime.getPartUtc(date, "year");
                  const isSelected =
                    stage === "years"
                      ? year === viewed.year
                      : index + 1 === viewed.month;
                  const isCurrent =
                    year === current.year &&
                    (stage === "years" || index + 1 === current.month);
                  return h.div
                    .id(`${gridId}-${stage}-${index}`)
                    .attr("role", "gridcell")
                    .attr("aria-selected", isSelected ? "true" : "false")
                    .children(
                      (index === active && !disabled ? activePeriod : item)
                        .attr("type", "button")
                        .attr("data-slot", "calendar-period")
                        .attr("data-selected", isSelected ? "" : undefined)
                        .attr("data-today", isCurrent ? "" : undefined)
                        .attr("data-focused", index === active ? "" : undefined)
                        .attr("tabindex", "-1")
                        .disabled(disabled || year > 9999)
                        .attr(
                          "aria-label",
                          stage === "months"
                            ? monthName(date, "long")
                            : String(year),
                        )
                        .on("click", Message.PickedPeriod({ month: date }))
                        .children(
                          stage === "months"
                            ? monthName(date, "short")
                            : String(year),
                        ),
                    );
                }),
              ),
          ),
        ),
    );
  },
});

export const registerCalendarPicker = () => {
  if (customElements.get(calendarElement.tag)) return;
  BrowserHost.defineElement(calendarElement.tag, CalendarPicker, {
    props: {
      pickerId: "calendar-picker",
      selectedDate: null,
      today: "1970-01-01",
      visibleWeekStart: null,
      selectionRevision: 0,
      disabled: false,
      sharedView: null,
      focusOnMount: false,
    },
  }).pipe(Layer.launch, Effect.runFork);
};

export const calendarPicker = <Message>(
  props: {
    id: string;
    selectedDate: string | null;
    today: string;
    visibleWeekStart: string | null;
    selectionRevision?: number;
    disabled?: boolean;
    onPick: (date: string) => Message;
    onInitialFocus?: () => Message;
    navigation?: {
      view: CalendarPickerView;
      onBrowse: (view: CalendarPickerView) => Message;
    };
  },
  h: HtmlBuilder<Message>,
): Html => {
  const element = calendarElement.withMessage(h);
  const { navigation, onInitialFocus } = props;
  return element([
    h.Id(props.id),
    element.PickerId(props.id),
    element.SelectedDate(props.selectedDate),
    element.Today(props.today),
    element.VisibleWeekStart(props.visibleWeekStart),
    element.SelectionRevision(props.selectionRevision ?? 0),
    element.Disabled(props.disabled ?? false),
    element.SharedView(navigation?.view ?? null),
    element.FocusOnMount(onInitialFocus !== undefined),
    element.OnPicked(({ date }) => props.onPick(date)),
    ...(onInitialFocus ? [element.OnFocused(onInitialFocus)] : []),
    ...(navigation
      ? [element.OnBrowsed(({ view }) => navigation.onBrowse(view))]
      : []),
  ]);
};
