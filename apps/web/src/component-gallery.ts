import { workspacePath } from "@orumai/core";
import {
  backIcon,
  buttonClassName,
  calendarIconPaths,
  calendarPicker,
  calendarPickerView,
  CalendarPickerView,
  checkbox,
  clockIconPaths,
  Tooltip,
} from "@orumai/ui";
import { Schema } from "effect";
import { Submodel } from "foldkit";
import type { Html, HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import { calendarPath } from "./calendar-contract.ts";
import { calendarDate, calendarWeekStart } from "./calendar-time.ts";

const examples = [
  { id: "unchecked", label: "Starts unchecked", disabled: false },
  { id: "checked", label: "Starts checked", disabled: false },
  { id: "disabled-unchecked", label: "Disabled, unchecked", disabled: true },
  { id: "disabled-checked", label: "Disabled, checked", disabled: true },
  { id: "accent", label: "Green accent", disabled: false },
] as const;
const ExampleId = Schema.Literals(examples.map(({ id }) => id));

const previewThemes = [
  { theme: "light", label: "Light theme" },
  { theme: "dark", label: "Dark theme" },
] as const;
type PreviewTheme = (typeof previewThemes)[number]["theme"];
const calendarExampleToday = "2026-12-09";
const calendarExampleDate = "2026-12-10";
export const todayShortcutKey = "T";

export const Model = Schema.Struct({
  checked: Schema.Record(ExampleId, Schema.Boolean),
  selectedDate: Schema.String,
  calendarView: CalendarPickerView,
});
type Model = typeof Model.Type;

export const initial: Model = {
  checked: {
    unchecked: false,
    checked: true,
    "disabled-unchecked": false,
    "disabled-checked": true,
    accent: true,
  },
  selectedDate: calendarExampleDate,
  calendarView: calendarPickerView(calendarExampleDate),
};

export const Message = defineMessageUnion({
  ToggledCheckbox: { id: ExampleId, checked: Schema.Boolean },
  PickedDate: { date: Schema.String },
  BrowsedCalendar: { view: CalendarPickerView },
});
type Message = typeof Message.Type;

export const selectToday = () =>
  Message.PickedDate({ date: calendarExampleToday });

export const update = (model: Model, message: Message): Model =>
  Message.match(message, {
    PickedDate: ({ date }) => ({
      ...model,
      selectedDate: date,
      calendarView: calendarPickerView(date),
    }),
    BrowsedCalendar: ({ view }) => ({
      ...model,
      calendarView: view,
    }),
    ToggledCheckbox: ({ id, checked }) => ({
      ...model,
      checked: { ...model.checked, [id]: checked },
    }),
  });

const previews = (
  h: HtmlBuilder<Message>,
  content: (theme: PreviewTheme) => Html[],
) =>
  h.div(
    [h.Class("component-gallery-previews")],
    previewThemes.map(({ theme, label }) =>
      h.section(
        [
          h.Key(theme),
          h.Class("component-gallery-preview"),
          h.DataAttribute("preview-theme", theme),
          h.AriaLabel(label),
        ],
        content(theme),
      ),
    ),
  );

const checkboxPreview = (model: Model, h: HtmlBuilder<Message>) =>
  h.section(
    [h.AriaLabelledBy("component-gallery-checkbox")],
    [
      h.h2([h.Id("component-gallery-checkbox")], ["Checkbox"]),
      previews(h, (theme) =>
        examples.map(({ id, label, disabled }) =>
          checkbox(
            {
              id: `gallery-${theme}-${id}`,
              label,
              checked: model.checked[id],
              disabled,
              ...(id === "accent" ? { accent: { background: "#8ddbb1" } } : {}),
              onToggle: (checked) => Message.ToggledCheckbox({ id, checked }),
            },
            h,
          ),
        ),
      ),
    ],
  );

const calendarPreview = (model: Model, h: HtmlBuilder<Message>) => {
  const visibleWeekStart = calendarWeekStart(calendarDate(model.selectedDate));

  return h.section(
    [h.AriaLabelledBy("component-gallery-calendar")],
    [
      h.h2([h.Id("component-gallery-calendar")], ["Calendar picker"]),
      previews(h, (theme) => [
        h.div(
          [h.Class("component-gallery-calendar")],
          [
            calendarPicker(
              {
                id: `gallery-calendar-${theme}`,
                selectedDate: model.selectedDate,
                today: calendarExampleToday,
                visibleWeekStart,
                navigation: {
                  view: model.calendarView,
                  onBrowse: (view) => Message.BrowsedCalendar({ view }),
                },
                onPick: (date) => Message.PickedDate({ date }),
              },
              h,
            ),
          ],
        ),
      ]),
    ],
  );
};

const tooltipPreview = (h: HtmlBuilder<Message>) =>
  h.section(
    [h.AriaLabelledBy("component-gallery-tooltip")],
    [
      h.h2([h.Id("component-gallery-tooltip")], ["Tooltip"]),
      previews(h, () => [
        Tooltip.iconTooltipGroup(
          {
            items: [
              {
                id: "calendar",
                label: "Calendar",
                iconPaths: calendarIconPaths,
                side: "top",
                trigger: { _tag: "Link", href: calendarPath },
              },
              {
                id: "today",
                label: "Select today",
                iconPaths: clockIconPaths,
                side: "top",
                shortcut: {
                  keys: `Shift+${todayShortcutKey}`,
                  keycaps: ["⇧", todayShortcutKey],
                },
                trigger: { _tag: "Button", activates: true },
              },
            ],
            onActivate: selectToday,
          },
          h,
        ),
      ]),
    ],
  );

export const view = Submodel.defineView<Model, Message>((model, h) =>
  h.main(
    [h.Class("component-gallery")],
    [
      h.div(
        [h.Class("component-gallery-content")],
        [
          h.header(
            [],
            [
              h.a(
                [
                  h.Href(workspacePath),
                  h.Class(buttonClassName({ variant: "ghost", size: "sm" })),
                ],
                [backIcon(h), "Workspace"],
              ),
              h.h1([], ["Components"]),
            ],
          ),
          checkboxPreview(model, h),
          calendarPreview(model, h),
          tooltipPreview(h),
        ],
      ),
    ],
  ),
);
