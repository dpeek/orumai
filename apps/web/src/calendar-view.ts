import { Temporal } from "@js-temporal/polyfill";
import {
  Dialog,
  DropdownMenu as Menu,
  ellipsisIconPaths,
  insetFocusRingClassName,
  plusIconPaths,
  Popover,
  sidebarClassNames,
} from "@orumai/ui";
import {
  alert,
  AlertDialog,
  button,
  CalendarPicker,
  Checkbox,
  ColorPicker,
  dialogFooterClassName,
  DropdownMenu,
  field,
  inputClassName,
  nativeSelect,
  NavigationDrawer,
  outlineIcon,
  PopoverPanel,
  textareaClassName,
} from "@orumai/ui/effect";
import { Effect, Layer, Schema } from "effect";
import { Component, Mount, UiSchema, View } from "effect/ui";
import { BrowserHost, Html } from "effect/ui/html";
import { CustomElement } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import { mapMessage } from "foldkit/mount";
import {
  CalendarFrequency,
  CalendarImportReport,
  CalendarOccurrence,
  CalendarSummary,
  calendarFeedUrlLimit,
  calendarImportLimitLabel,
  calendarNameLimit,
  calendarReminderMinutes,
  defaultCalendarColor,
} from "./calendar-contract.ts";
import { calendarDate, calendarDays } from "./calendar-time.ts";
import {
  calendarTimelineDay,
  calendarTimelinePoint,
  minutesInDay,
  slotMinutes,
} from "./calendar-timeline.ts";
import * as Calendar from "./calendar.ts";
import { settingsSectionPath } from "./settings-route.ts";
import {
  screenHeader,
  workspace,
  type ScreenSwitcherInputs,
} from "./workspace.ts";

const { Message } = Calendar;
const model = Calendar.Model.fields;
const Navigation = Schema.Struct({
  date: model.date,
  today: Schema.String,
  weekStart: Schema.NullOr(Schema.String),
  selectionRevision: model.sidebarSelectionRevision,
  pickerView: model.sheetPickerView,
  calendarRows: Schema.Array(
    Schema.Struct({
      calendar: CalendarSummary,
      visible: Schema.Boolean,
      menuOpen: Schema.Boolean,
    }),
  ),
  addMenuOpen: Schema.Boolean,
  drawer: model.folderSheet,
  readOnly: Schema.Boolean,
  busy: Schema.Boolean,
  disabled: Schema.Boolean,
});
const Management = UiSchema.TaggedEnum({
  Calendar: { editor: Calendar.CalendarEditor },
  Subscription: {
    form: Calendar.SubscriptionForm,
    name: Schema.String,
  },
  Import: { name: Schema.String, report: Schema.NullOr(CalendarImportReport) },
});
const Screen = UiSchema.TaggedEnum({
  Side: { navigation: Navigation },
  Drawer: { navigation: Navigation },
  DrawerTrigger: { drawer: model.folderSheet, disabled: Schema.Boolean },
  DateControls: { view: model.view, disabled: Schema.Boolean },
  Period: { view: model.view, date: Schema.String },
  ViewSelect: { view: model.view, disabled: Schema.Boolean },
  Schedule: {
    date: model.date,
    zone: model.zone,
    view: model.view,
    current: Calendar.Slot,
    slotFocus: model.slotFocus,
    week: Schema.NullOr(
      Schema.Struct({
        incomplete: Schema.Boolean,
        events: Schema.Array(CalendarOccurrence),
      }),
    ),
    calendars: Schema.Array(CalendarSummary),
    selected: model.selected,
    detailsOpen: Schema.Boolean,
    deleteDialogOpen: model.deleteDialogOpen,
    deletePending: Schema.Boolean,
    deleteSeries: model.deleteSeries,
    deleteError: model.deleteError,
    notice: model.notice,
    error: model.error,
    hasForm: Schema.Boolean,
    disabled: Schema.Boolean,
    busy: Schema.Boolean,
    readOnly: Schema.Boolean,
    loading: Schema.Boolean,
    eventUnavailable: model.eventUnavailable,
    coverage: model.coverage,
  },
  Management: { form: Management, error: model.error, busy: Schema.Boolean },
  EventEditor: {
    editor: Calendar.EventEditor,
    calendars: Schema.Array(CalendarSummary),
    error: model.error,
    busy: Schema.Boolean,
    saving: Schema.Boolean,
    remindersAvailable: Schema.Boolean,
  },
});
const Event = UiSchema.TaggedEnum({
  Interacted: { message: Calendar.Message },
});
const interact = (message: typeof Calendar.Message.Type) =>
  Event.Interacted({ message });
type H = Html.H<typeof Event.Type>;
type Schedule = typeof Screen.cases.Schedule.Type;
type Navigation = typeof Navigation.Type;
const element = CustomElement.define({
  tag: "orumai-calendar-view",
  properties: { screen: Schema.NullOr(Screen) },
  events: { interacted: Event.cases.Interacted },
});

const plain = (day: string, options: Intl.DateTimeFormatOptions) =>
  calendarDate(day).toLocaleString(undefined, options);
const clock = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat(undefined, { timeStyle: "short", timeZone }).format(
    Temporal.Instant.from(iso).epochMilliseconds,
  );
const localDate = (iso: string, timeZone: string) =>
  Temporal.Instant.from(iso)
    .toZonedDateTimeISO(timeZone)
    .toPlainDate()
    .toString();
const viewChoices = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
];
const scheduleTitle = (view: Schedule["view"], start: string) =>
  plain(start, {
    month: "long",
    year: "numeric",
    ...(view === "day" ? { weekday: "long", day: "numeric" } : {}),
  });

const dateNavigation = (
  { view, disabled }: typeof Screen.cases.DateControls.Type,
  h: H,
) => {
  const shift = (direction: -1 | 1) =>
    button(h, {
      variant: "outline",
      size: "icon-sm",
      props: { disabled },
      onPress: interact(Message.ShiftedPeriod({ direction })),
    })
      .attr("aria-label", `${direction === -1 ? "Previous" : "Next"} ${view}`)
      .children(
        outlineIcon(h, [direction === -1 ? "m15 18-6-6 6-6" : "m9 18 6-6-6-6"]),
      );
  return h.div
    .class("calendar-date-navigation")
    .attrs({
      role: "group",
      "aria-label": "Calendar date navigation",
      "data-slot": "button-group",
    })
    .children(
      shift(-1),
      button(h, {
        variant: "outline",
        size: "sm",
        props: { disabled },
        onPress: interact(Message.JumpedToToday()),
      })
        .attr("id", Calendar.calendarTodayId)
        .children("Today"),
      shift(1),
    );
};

const addCalendarActions = [
  { action: "create", label: "Create calendar", iconPaths: plusIconPaths },
  {
    action: "subscribe",
    label: "Subscribe by URL",
    iconPaths: [
      "m10 13 4-4M8 16l-1 1a3 3 0 0 1-4-4l4-4a3 3 0 0 1 4 0m2 6a3 3 0 0 0 4 0l4-4a3 3 0 0 0-4-4l-1 1",
    ],
  },
];
const calendarActions = (subscribed: boolean): readonly Menu.Item<string>[] => [
  {
    action: "edit",
    label: "Edit",
    iconPaths: ["m15 5 4 4M4 20l4-.8L20 7a2.1 2.1 0 0 0-3-3L4.8 16z"],
  },
  ...(subscribed
    ? []
    : [
        {
          action: "import",
          label: "Import",
          iconPaths: ["M12 15V3m-4 4 4-4 4 4M4 15v5h16v-5"],
        },
      ]),
  {
    action: "export",
    label: "Export",
    iconPaths: ["M12 3v12m-4-4 4 4 4-4M4 15v5h16v-5"],
  },
  ...(subscribed
    ? [{ action: "unsubscribe", label: "Unsubscribe", iconPaths: ["M5 12h14"] }]
    : []),
];

const actionMenu = (
  h: H,
  target: typeof Calendar.MenuTarget.Type,
  label: string,
  disabled: boolean,
  open: boolean,
  items: readonly Menu.Item<string>[],
) =>
  DropdownMenu(h, {
    key: Calendar.menuId(target),
    props: {
      menuId: Calendar.menuId(target),
      label,
      open,
      contextLabel: null,
      rowLinkId: null,
      hideRowTrigger: false,
      triggerSize: "icon-xs",
      triggers: [
        {
          label,
          iconPaths: target.calendarId ? ellipsisIconPaths : plusIconPaths,
          ...(target.calendarId ? { className: "calendar-nav-trigger" } : {}),
        },
      ],
      content: { options: { side: "bottom", align: "end", disabled }, items },
    },
    onEmit: (event) => {
      switch (event._tag) {
        case "Opened":
          return interact(
            Message.GotMenuMessage({ target, message: Menu.Message.Opened() }),
          );
        case "Closed":
          return interact(
            Message.GotMenuMessage({
              target,
              message: Menu.Message.Closed({ focusLeft: event.focusLeft }),
            }),
          );
        case "Picked":
          return interact(
            Message.GotMenuMessage({
              target,
              message: Menu.Message.SelectedItem({ item: event.action }),
            }),
          );
        case "Submenu":
          return undefined;
      }
    },
  });

const checkboxAccent = (color: string) => {
  const linear = (offset: number) => {
    const channel = Number.parseInt(color.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  };
  const luminance =
    0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5);
  return {
    background: color,
    foreground: luminance <= 0.179 ? "#fff" : "#000",
  };
};

const subscriptionStatus = (
  subscription: typeof CalendarSummary.Type.subscription,
) => {
  if (!subscription) return null;
  if (subscription.refreshFailed)
    return subscription.lastUpdatedAt === null
      ? "Refresh failed · Awaiting first update"
      : "Refresh failed";
  return subscription.lastUpdatedAt === null ? "Waiting for feed" : null;
};

const addCalendar = (
  navigation: Navigation,
  surface: "sidebar" | "sheet",
  h: H,
) =>
  !navigation.readOnly &&
  actionMenu(
    h,
    { calendarId: null, surface },
    "Add calendar",
    navigation.disabled,
    navigation.addMenuOpen,
    addCalendarActions,
  );

const calendarNavigation = (
  screen: Navigation,
  surface: "sidebar" | "sheet",
  h: H,
) => {
  const inSheet = surface === "sheet";
  const calendarList = h.ul
    .class(sidebarClassNames.list)
    .attr("role", "list")
    .children(
      screen.calendarRows.map(({ calendar, visible, menuOpen }) => {
        const status = subscriptionStatus(calendar.subscription);
        return h.li.key(calendar.id).children(
          h.div.class("calendar-nav-row").children(
            Checkbox(h, {
              key: calendar.id,
              props: {
                controlId: `calendar-visible-${surface}-${calendar.id}`,
                label: calendar.name,
                checked: visible,
                accent: checkboxAccent(calendar.color),
                disabled: false,
                trailing: false,
              },
              onEmit: {
                Toggled: ({ checked }) =>
                  interact(
                    Message.ToggledCalendar({ id: calendar.id, checked }),
                  ),
              },
            }),
            !screen.readOnly &&
              actionMenu(
                h,
                { calendarId: calendar.id, surface },
                `Actions for ${calendar.name}`,
                screen.disabled,
                menuOpen,
                calendarActions(Boolean(calendar.subscription)),
              ),
          ),
          status &&
            h.p.class("calendar-muted calendar-nav-status").children(status),
        );
      }),
    );
  return h.nav
    .class("workspace-sidebar-groups")
    .attr("aria-label", "Calendar navigation")
    .children(
      CalendarPicker(h, {
        props: {
          pickerId: `calendar-date-${surface}`,
          selectedDate: screen.date,
          today: screen.today,
          visibleWeekStart: screen.weekStart,
          selectionRevision: inSheet ? 0 : screen.selectionRevision,
          disabled: screen.busy,
          sharedView: inSheet ? screen.pickerView : null,
          focusOnMount: false,
        },
        onEmit: {
          Picked: ({ date }) =>
            interact(
              inSheet
                ? Message.SelectedSheetDate({ date })
                : Message.SelectedDate({ date }),
            ),
          Browsed: ({ view }) =>
            inSheet
              ? interact(Message.BrowsedSheetPicker({ view }))
              : undefined,
          Focused: () => undefined,
        },
      }),
      inSheet
        ? calendarList
        : h.section
            .attrs({ "aria-label": "Calendars", "data-slot": "sidebar-group" })
            .children(
              h.div
                .class(sidebarClassNames.groupHeader)
                .attr("data-slot", "sidebar-group-header")
                .children(
                  h.h2
                    .class(sidebarClassNames.groupLabel)
                    .children("Calendars"),
                  addCalendar(screen, surface, h),
                ),
              calendarList,
            ),
    );
};

const drawerView = (navigation: Navigation, h: H) =>
  NavigationDrawer(h, {
    props: {
      config: {
        id: navigation.drawer.id,
        title: "Calendars",
        triggerId: Calendar.calendarDrawerId,
        open: navigation.drawer.isOpen,
        hasHeaderActions: !navigation.readOnly,
        contentInSlots: true,
      },
    },
    slots: {
      headerActions: addCalendar(navigation, "sheet", h),
      content: calendarNavigation(navigation, "sheet", h),
    },
    onEmit: {
      Dismissed: () => interact(Calendar.closeFolderSheet()),
      Closed: () =>
        interact(Calendar.toFolderSheet(Dialog.Message.CompletedCloseDialog())),
    },
  });

const refreshButton = (h: H) =>
  button(h, {
    variant: "outline",
    onPress: interact(Message.Retried()),
  }).children("Refresh calendar");

const eventDetailsId = Popover.panelId("calendar-event-details");
const eventDetailsTitleId = `${eventDetailsId}-title`;
const detailsView = (
  selected: typeof Calendar.SelectedEvent.Type,
  screen: Schedule,
  h: H,
) => {
  const { anchorId, event, returnFocus } = selected;
  const date = (value: string) =>
    plain(value, { weekday: "short", month: "short", day: "numeric" });
  const time = (value: string) =>
    `${date(localDate(value, screen.zone))}, ${clock(value, screen.zone)}`;
  const last = event.allDay ? calendarDays(event.end, -1) : event.end;
  const when = event.allDay
    ? (event.start === last
        ? date(event.start)
        : `${date(event.start)} – ${date(last)}`) + " · All day"
    : event.start === event.end
      ? time(event.start)
      : `${time(event.start)} – ${time(event.end)}`;
  const calendar = screen.calendars.find(({ id }) => id === event.calendarId);
  const error = screen.deleteDialogOpen ? null : screen.deleteError;
  const editorButton = (
    action: "edit" | "delete",
    series: boolean,
    label: string,
  ) => {
    const editing = action === "edit";
    const id = editing
      ? Calendar.editEventId(series)
      : Calendar.deleteEventId(series);
    return button(h, {
      variant: editing && !series ? "outline" : "ghost",
      props: { disabled: screen.busy },
      onPress: interact(
        editing
          ? Message.EditEvent({ series })
          : Message.RequestedDelete({ series }),
      ),
    })
      .attrs({
        id,
        "aria-haspopup": "dialog",
        "aria-controls": editing
          ? Calendar.formDialogId
          : Calendar.deleteDialogId,
        autofocus: returnFocus === id ? "" : undefined,
      })
      .children(label);
  };
  return PopoverPanel(h, {
    props: {
      panelId: eventDetailsId,
      contentId: "",
      anchorId,
      label: "",
      labelledBy: eventDetailsTitleId,
      open: screen.detailsOpen,
      placement: "bottom-start",
      topLayer: true,
      backdrop: false,
      panelClassName: "calendar-event-popover",
      compact: false,
      focusSelector: "",
      focusPanel: returnFocus === undefined,
      sideOffset: 6,
    },
    slots: {
      content: h.div.class("calendar-event-popover-content").children(
        h.h2.attr("id", eventDetailsTitleId).children(event.title),
        h.p.class("calendar-muted").children(when),
        h.p
          .class("calendar-muted")
          .children(
            calendar?.name ?? "Calendar",
            calendar?.subscription && " · Read-only",
          ),
        event.recurring &&
          h.p.class("calendar-muted").children("Recurring event"),
        event.location && h.p.children(event.location),
        event.description &&
          h.p.class("calendar-notes").children(event.description),
        event.draft?.reminder &&
          h.p.children(`Reminder ${calendarReminderMinutes} minutes before`),
        error && h.p.children(error),
        h.div.class("calendar-actions").children(
          !screen.readOnly &&
            event.draft &&
            editorButton(
              "edit",
              false,
              event.recurring ? "Edit occurrence" : "Edit",
            ),
          !screen.readOnly &&
            event.series &&
            editorButton("edit", true, "Edit series"),
          !screen.readOnly &&
            Calendar.canDeleteEvent(event) &&
            editorButton(
              "delete",
              false,
              event.recurring ? "Delete occurrence" : "Delete",
            ),
          !screen.readOnly &&
            event.series &&
            editorButton("delete", true, "Delete series"),
          error && refreshButton(h),
          button(h, {
            variant: "ghost",
            props: { disabled: screen.busy },
            onPress: interact(Message.ClosedEventDetails({ anchorId })),
          }).children("Close"),
        ),
      ),
    },
    onEmit: {
      CloseRequested: ({ focusLeft }) =>
        focusLeft
          ? undefined
          : interact(Message.ClosedEventDetails({ anchorId })),
    },
  });
};

const deleteDialog = (screen: Schedule, h: H) => {
  const target = screen.deleteSeries
    ? "series"
    : screen.selected?.event.recurring
      ? "occurrence"
      : "event";
  return AlertDialog(h, {
    props: {
      config: {
        id: Calendar.deleteDialogId,
        triggerId: Calendar.deleteEventId(screen.deleteSeries),
        open: screen.deleteDialogOpen,
        title: `Delete ${target}?`,
        description: `“${screen.selected?.event.title ?? ""}” will be removed from your calendar. This action cannot be undone.`,
        confirmLabel: `Delete ${target}`,
        pendingLabel: "Deleting…",
        pending: screen.deletePending,
        disabled: false,
        error: screen.deleteError,
      },
    },
    onEmit: {
      Dismissed: () => interact(Message.DismissedDeleteDialog()),
      Closed: () => interact(Message.ClosedDeleteDialog()),
      Confirmed: () => interact(Message.ConfirmedDelete()),
    },
  });
};

const hours = Array.from({ length: 24 }, (_, hour) => hour * 60);
const timeAt = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
  timeZone: "UTC",
});
const timeLabel = (minute: number) =>
  timeAt.format(Date.UTC(2000, 0, 1, 0, minute));
const percent = (minute: number) => `${(minute * 100) / minutesInDay}%`;
const ScrollTimeline = Mount.make(
  "ScrollCalendarTimeline",
  { args: { minute: Schema.Number } },
  (element: HTMLDivElement, { minute }) =>
    Effect.sync(() => {
      const hours = element.querySelector<HTMLElement>(".calendar-hours");
      if (hours)
        element.scrollTop = (hours.offsetHeight * minute) / minutesInDay;
      return Component.noop;
    }),
);

const nextSlot = (
  timeline: readonly { day: string; slots: readonly number[] }[],
  dayIndex: number,
  index: number,
  key: string,
) => {
  const column = timeline[dayIndex]!;
  const slots = column.slots;
  if (key === "ArrowLeft" || key === "ArrowRight") {
    const adjacent = timeline[dayIndex + (key === "ArrowLeft" ? -1 : 1)];
    const minute =
      adjacent?.slots.find((value) => value >= slots[index]!) ??
      adjacent?.slots.at(-1);
    return adjacent && minute !== undefined
      ? { day: adjacent.day, minute }
      : undefined;
  }
  const minute =
    key === "ArrowUp"
      ? slots[index - 1]
      : key === "ArrowDown"
        ? slots[index + 1]
        : key === "Home"
          ? slots[0]
          : key === "End"
            ? slots.at(-1)
            : undefined;
  return minute === undefined ? undefined : { day: column.day, minute };
};

const timelineView = (
  screen: Schedule,
  events: readonly CalendarOccurrence[],
  h: H,
) => {
  const start =
    screen.view === "day" ? screen.date : Calendar.weekStart(screen.date);
  const days =
    screen.view === "day"
      ? [start]
      : Array.from({ length: 7 }, (_, offset) => calendarDays(start, offset));
  const timeline = days.map((day) => ({
    day,
    ...calendarTimelineDay(events, day, screen.zone),
  }));
  const focusedDay = timeline.find(({ day }) => day === screen.date)!;
  const focus = screen.slotFocus ?? {
    day: screen.date,
    minute:
      focusedDay.slots.find((minute) => minute >= 9 * 60) ??
      focusedDay.slots[0],
  };
  const firstEvent = Math.min(
    8 * 60,
    ...timeline.flatMap(({ timed }) =>
      timed.slice(0, 1).map((item) => item.start),
    ),
  );
  const eventButton = (
    day: string,
    event: CalendarOccurrence,
    time: string,
    accessibleTime: string,
    placement?: { start: number; end: number; lane: number; lanes: number },
  ) => {
    const calendar = screen.calendars.find(({ id }) => id === event.calendarId);
    const label = [
      event.title,
      accessibleTime,
      calendar?.name ?? "Calendar",
    ].join(", ");
    const anchorId = Calendar.eventAnchorId(event, day);
    const expanded = screen.selected?.anchorId === anchorId;
    return h.button
      .key(`${event.id}:${event.occurrence}`)
      .class(`calendar-event ${insetFocusRingClassName}`)
      .attrs({
        id: anchorId,
        type: "button",
        "data-slot": "calendar-event",
        "aria-label": label,
        "aria-haspopup": "dialog",
        "aria-expanded": expanded ? "true" : "false",
        "aria-controls": expanded ? eventDetailsId : undefined,
        title: label,
      })
      .style({
        "--calendar-event-color": calendar?.color ?? defaultCalendarColor,
        ...(placement
          ? {
              "--event-top": percent(placement.start),
              "--event-height": percent(placement.end - placement.start),
              "--event-offset": `${(placement.lane * 100) / placement.lanes}%`,
              "--event-width": `${100 / placement.lanes}%`,
            }
          : {}),
      })
      .disabled(screen.disabled)
      .on("click", () => interact(Message.OpenedEvent({ anchorId, event })))
      .children(
        h.span.class("calendar-event-title").children(event.title),
        time && h.span.class("calendar-event-time").children(time),
      );
  };

  return h.div
    .key("calendar-timeline")
    .class("calendar-timeline-scroll")
    .attrs({
      role: "region",
      "aria-label": screen.view === "week" ? "Week schedule" : "Day schedule",
    })
    .onMount(
      ScrollTimeline({
        minute: Math.max(6 * 60, Math.floor(firstEvent / 60) * 60),
      }),
    )
    .children(
      h.div
        .class("calendar-timeline")
        .attr("data-view", screen.view)
        .style({ "--calendar-days": String(days.length) })
        .children(
          h.div.class("calendar-timeline-header").children(
            screen.view === "week" &&
              h.div.class("calendar-timeline-row calendar-dates").children(
                h.span
                  .class("calendar-time-gutter")
                  .attr("aria-hidden", "true"),
                days.map((day) =>
                  h.button
                    .key(day)
                    .attrs({
                      type: "button",
                      "data-slot": "calendar-date",
                      "data-selected": String(day === screen.date),
                      "aria-current":
                        day === screen.current.day ? "date" : undefined,
                      "aria-pressed": day === screen.date ? "true" : "false",
                      "aria-label": plain(day, { dateStyle: "full" }),
                    })
                    .disabled(screen.disabled)
                    .on("click", () =>
                      interact(Message.SelectedDate({ date: day })),
                    )
                    .children(
                      h.span.children(plain(day, { weekday: "short" })),
                      h.span
                        .class("calendar-date-number")
                        .children(String(calendarDate(day).day)),
                    ),
                ),
              ),
            h.div.class("calendar-timeline-row calendar-all-day").children(
              h.span.class("calendar-time-gutter").children("All day"),
              timeline.map(({ day, allDay }) =>
                h.div
                  .key(day)
                  .class("calendar-all-day-events")
                  .children(
                    allDay.map((event) =>
                      eventButton(
                        day,
                        event,
                        "",
                        `All day, ${plain(day, { dateStyle: "full" })}`,
                      ),
                    ),
                  ),
              ),
            ),
          ),
          h.div.class("calendar-timeline-row calendar-hours").children(
            h.div
              .class("calendar-time-gutter calendar-axis")
              .attr("aria-hidden", "true")
              .children(
                hours.map((minute) =>
                  h.span
                    .style({ top: percent(minute) })
                    .children(timeLabel(minute)),
                ),
              ),
            timeline.map(({ day, timed, slots }, dayIndex) => {
              const dateLabel = plain(day, { dateStyle: "full" });
              return h.div
                .key(day)
                .class("calendar-time-column")
                .attrs({
                  role: "group",
                  "aria-label": dateLabel,
                })
                .children(
                  !screen.readOnly &&
                    slots.map((minute, index) => {
                      const slot = { day, minute };
                      return h.button
                        .key(String(minute))
                        .attrs({
                          id: Calendar.slotId(slot),
                          type: "button",
                          "data-slot": "calendar-time-slot",
                          "aria-haspopup": "dialog",
                          "aria-controls": Calendar.formDialogId,
                          "aria-label": `New event, ${dateLabel}, ${timeLabel(minute)}`,
                          tabindex:
                            focus.day === day && focus.minute === minute
                              ? "0"
                              : "-1",
                        })
                        .style({
                          top: percent(minute),
                          height: percent(slotMinutes),
                        })
                        .disabled(screen.disabled)
                        .on("click", () => interact(Message.NewEvent(slot)))
                        .on(
                          "keydown",
                          ({ key, alt, ctrl, meta, shift }) => {
                            if (alt || ctrl || meta || shift) return undefined;
                            const slot = nextSlot(
                              timeline,
                              dayIndex,
                              index,
                              key,
                            );
                            return slot
                              ? interact(Message.FocusedSlot({ slot }))
                              : undefined;
                          },
                          { preventDefault: true },
                        );
                    }),
                  timed.map((item) => {
                    const event = item.event;
                    const start = clock(event.start, screen.zone);
                    const end = clock(event.end, screen.zone);
                    return eventButton(
                      day,
                      event,
                      item.continues ? "Continues" : start,
                      `${dateLabel}, ${item.continues ? "continues until " + end : start + " – " + end}`,
                      item,
                    );
                  }),
                  day === screen.current.day &&
                    h.span
                      .class("calendar-current-time")
                      .attrs({
                        role: "img",
                        "aria-label": `Current time, ${timeLabel(screen.current.minute)}`,
                      })
                      .style({ top: percent(screen.current.minute) }),
                );
            }),
          ),
        ),
    );
};

const scheduleView = (screen: Schedule, h: H) => {
  const { coverage } = screen;
  const error = screen.hasForm ? null : screen.error;
  const deleteError =
    !screen.hasForm && !screen.selected ? screen.deleteError : null;
  return h.div.class("workspace-list calendar").children(
    alert(
      {
        message: error,
        severity: "error",
        announcement: "alert",
        action: error ? refreshButton(h) : undefined,
      },
      h,
    ),
    !error &&
      deleteError &&
      alert(
        {
          message: deleteError,
          severity: "error",
          announcement: "static",
          action: refreshButton(h),
        },
        h,
      ),
    alert(
      { message: screen.notice, severity: "success", announcement: "status" },
      h,
    ),
    alert(
      {
        message: screen.eventUnavailable ? "Event unavailable." : null,
        severity: "info",
        announcement: "status",
      },
      h,
    ),
    screen.readOnly &&
      h.p.attr("role", "status").children("Offline · Read-only"),
    coverage &&
      coverage !== "complete" &&
      h.p
        .attr("role", "status")
        .children(
          screen.readOnly
            ? coverage === "history"
              ? "Calendar history download paused"
              : "Calendar download paused"
            : coverage === "history"
              ? "Downloading Calendar history…"
              : "Downloading upcoming events…",
        ),
    !screen.week &&
      screen.loading &&
      h.p.attr("role", "status").children("Loading calendar…"),
    screen.week?.incomplete &&
      h.p
        .attr("role", "status")
        .children("Some events could not be displayed in this week."),
    screen.week && timelineView(screen, screen.week.events, h),
    screen.selected && detailsView(screen.selected, screen, h),
    deleteDialog(screen, h),
  );
};

const cancelButton = (
  h: H,
  busy: boolean,
  initialFocus = false,
  label = "Cancel",
) =>
  button(h, {
    variant: label === "Done" ? "ghost" : "outline",
    props: { disabled: busy },
    onPress: interact(Calendar.requestFormClose),
  })
    .attr("autofocus", initialFocus ? "" : undefined)
    .children(label);

const submitButton = (
  h: H,
  id: string,
  label: string,
  busy: boolean,
  destructive = false,
) =>
  button(h, {
    variant: destructive ? "destructive" : "primary",
    props: { type: "submit", disabled: busy, focusableWhenDisabled: true },
  })
    .attrs({ id, "aria-busy": busy ? "true" : "false" })
    .children(label);

const footer = (h: H, ...children: View.Content<typeof Event.Type>[]) =>
  h.div
    .class(dialogFooterClassName)
    .attr("data-slot", "dialog-footer")
    .children(...children);

const isFrequency = Schema.is(CalendarFrequency);
const repeatOptions = [
  { label: "Does not repeat", value: "" },
  { label: "Daily", value: "daily" },
  { label: "Weekly", value: "weekly" },
  { label: "Monthly", value: "monthly" },
];

const eventEditorTitle = (editor: typeof Calendar.EventEditor.Type) =>
  editor.scope === "series"
    ? "Edit series"
    : editor.scope === "occurrence"
      ? "Edit occurrence"
      : editor.revision
        ? "Edit event"
        : "New event";

const eventEditorView = (
  {
    editor,
    calendars,
    error,
    busy,
    saving,
    remindersAvailable,
  }: typeof Screen.cases.EventEditor.Type,
  h: H,
) => {
  const { draft, scope, repeat } = editor;
  const occurrence = scope === "occurrence";
  const canSetReminder = !draft.allDay && !occurrence;
  const draftInput = (
    label: string,
    fieldName: "title" | "location" | "start" | "end",
    attributes: Record<string, string | undefined>,
  ) =>
    field(
      h,
      label,
      h.input
        .class(inputClassName)
        .attrs({ "data-slot": "input", ...attributes })
        .value(draft[fieldName])
        .disabled(busy)
        .on("input", ({ value }) =>
          interact(Message.ChangedText({ field: fieldName, value })),
        ),
    );
  const dateInput = {
    type: draft.allDay ? "date" : "datetime-local",
    required: "",
    step: draft.allDay ? undefined : "1",
  };
  return h.div.class("calendar-form-content").children(
    alert({ message: error, severity: "error", announcement: "alert" }, h),
    h.form
      .on("submit", interact(Message.SavedEvent()), {
        preventDefault: "always",
      })
      .children(
        draftInput("Title", "title", {
          id: editor.fromCreateMenu ? Calendar.creationTitleId : undefined,
          type: "text",
          required: "",
          maxlength: "250",
          autofocus: "",
        }),
        nativeSelect(h, {
          label: "Calendar",
          value: editor.calendarId,
          options: calendars.map(({ id, name }) => ({
            value: id,
            label: name,
          })),
          disabled: busy || occurrence,
          onChange: (id) => interact(Message.ChangedEventCalendar({ id })),
        }),
        Checkbox(h, {
          key: "all-day",
          props: {
            controlId: "calendar-event-all-day",
            label: "All day",
            checked: draft.allDay,
            disabled: busy,
            accent: null,
          },
          onEmit: {
            Toggled: ({ checked }) =>
              interact(Message.ToggledAllDay({ checked })),
          },
        }),
        h.div
          .class("calendar-form-dates")
          .children(
            draftInput(
              draft.allDay
                ? "First day"
                : scope === "series"
                  ? "Series starts"
                  : "Starts",
              "start",
              dateInput,
            ),
            draftInput(draft.allDay ? "Last day" : "Ends", "end", dateInput),
          ),
        !draft.allDay && h.p.class("calendar-muted").children(draft.timeZone),
        !occurrence &&
          nativeSelect(h, {
            label: "Repeat",
            value: repeat?.frequency ?? "",
            options: repeatOptions,
            disabled: busy,
            onChange: (value) =>
              interact(
                Message.ChangedFrequency({
                  frequency: isFrequency(value) ? value : null,
                }),
              ),
          }),
        !occurrence &&
          repeat &&
          field(
            h,
            "Repeat until (optional)",
            h.input
              .class(inputClassName)
              .attrs({
                "data-slot": "input",
                type: "date",
                min: draft.start.slice(0, 10),
              })
              .value(repeat.until ?? "")
              .disabled(busy)
              .on("input", ({ value: until }) =>
                interact(Message.ChangedRepeatEnd({ until })),
              ),
          ),
        draftInput("Location", "location", { type: "text", maxlength: "500" }),
        field(
          h,
          "Notes",
          h.textarea
            .class(textareaClassName)
            .attrs({ "data-slot": "textarea", maxlength: "8000" })
            .value(draft.description)
            .disabled(busy)
            .on("input", ({ value }) =>
              interact(Message.ChangedText({ field: "description", value })),
            ),
        ),
        canSetReminder &&
          Checkbox(h, {
            key: "reminder",
            props: {
              controlId: "calendar-event-reminder",
              label: `Remind me ${calendarReminderMinutes} minutes before`,
              checked: draft.reminder,
              disabled: busy,
              accent: null,
            },
            onEmit: {
              Toggled: ({ checked }) =>
                interact(Message.ToggledReminder({ checked })),
            },
          }),
        canSetReminder &&
          !remindersAvailable &&
          h.p
            .class("calendar-muted")
            .children(
              "Set up notifications on a device in ",
              h.a
                .attr("href", settingsSectionPath("notifications"))
                .on("click", interact(Message.ClosedEventEditor()))
                .children("Settings → Notifications"),
              ".",
            ),
        footer(
          h,
          button(h, {
            variant: "outline",
            props: { disabled: busy },
            onPress: interact(Message.ClosedEventEditor()),
          }).children("Cancel"),
          button(h, {
            props: {
              type: "submit",
              disabled: busy,
              focusableWhenDisabled: saving,
            },
          })
            .attrs({
              id: Calendar.eventSubmitId,
              "aria-busy": saving ? "true" : "false",
            })
            .children(
              saving
                ? "Saving…"
                : scope === "series"
                  ? "Save series"
                  : "Save event",
            ),
        ),
      ),
  );
};

const textField = (
  h: H,
  {
    label,
    type,
    value,
    max,
    disabled,
    initialFocus,
    change,
  }: {
    label: string;
    type: "text" | "url";
    value: string;
    max: number;
    disabled: boolean;
    initialFocus: boolean;
    change: (value: string) => typeof Calendar.Message.Type;
  },
) =>
  field(
    h,
    label,
    h.input
      .class(inputClassName)
      .attrs({
        type,
        "data-slot": "input",
        required: "",
        maxlength: String(max),
        autofocus: initialFocus ? "" : undefined,
      })
      .value(value)
      .disabled(disabled)
      .on("input", ({ value }) => interact(change(value))),
  );

const managementView = (
  { form, busy, error }: typeof Screen.cases.Management.Type,
  h: H,
) =>
  h.div.class("calendar-form-content").children(
    alert({ message: error, severity: "error", announcement: "alert" }, h),
    Management.match(form, {
      Calendar: ({ editor }) =>
        h.form
          .on(
            "submit",
            () => (busy ? undefined : interact(Message.SavedCalendar())),
            { preventDefault: "always" },
          )
          .children(
            textField(h, {
              label: "Calendar name",
              type: "text",
              value: editor.name,
              max: calendarNameLimit,
              disabled: busy,
              initialFocus: true,
              change: (name) => Message.ChangedName({ name }),
            }),
            h.div.class("calendar-colour-field").children(
              h.span.children("Colour"),
              ColorPicker(h, {
                key: editor.id,
                props: {
                  pickerId: "calendar-color-picker",
                  defaultValue: editor.color,
                  label: "Calendar colour",
                  disabled: busy,
                },
                onEmit: {
                  Changed: ({ color }) =>
                    interact(Message.ChangedColor({ color })),
                },
              }),
            ),
            footer(
              h,
              cancelButton(h, busy),
              submitButton(
                h,
                Calendar.calendarSubmitId,
                busy
                  ? "Saving…"
                  : editor.create
                    ? "Create calendar"
                    : "Save changes",
                busy,
              ),
            ),
          ),
      Subscription: ({ form, name }) => {
        const subscribing = form._tag === "Subscribe";
        return h.form
          .on(
            "submit",
            () => (busy ? undefined : interact(Message.SavedSubscription())),
            { preventDefault: "always" },
          )
          .children(
            subscribing
              ? [
                  textField(h, {
                    label: "Calendar name",
                    type: "text",
                    value: form.name,
                    max: calendarNameLimit,
                    disabled: busy,
                    initialFocus: true,
                    change: (value) =>
                      Message.ChangedSubscription({ field: "name", value }),
                  }),
                  textField(h, {
                    label: "Feed URL",
                    type: "url",
                    value: form.url,
                    max: calendarFeedUrlLimit,
                    disabled: busy,
                    initialFocus: false,
                    change: (value) =>
                      Message.ChangedSubscription({ field: "url", value }),
                  }),
                  h.p
                    .class("calendar-muted")
                    .children("Use a public HTTPS or webcal:// iCalendar URL."),
                ]
              : h.p.children(
                  `Remove ${name} and its events from your calendars?`,
                ),
            footer(
              h,
              cancelButton(h, busy, !subscribing),
              submitButton(
                h,
                Calendar.calendarSubmitId,
                subscribing
                  ? busy
                    ? "Subscribing…"
                    : "Subscribe"
                  : busy
                    ? "Unsubscribing…"
                    : "Unsubscribe",
                busy,
                !subscribing,
              ),
            ),
          );
      },
      Import: ({ report }) =>
        report
          ? h.div.class("calendar-import-preview").children(
              alert(
                {
                  message: `${report.available} ready to import · ${report.existing} already imported · ${report.total - report.available - report.existing} skipped`,
                  severity: report.warnings.length ? "warning" : "info",
                  announcement: "status",
                },
                h,
              ),
              report.warnings.length > 0 &&
                h.ul
                  .class("calendar-import-warnings")
                  .children(
                    report.warnings.map((warning) => h.li.children(warning)),
                  ),
              footer(
                h,
                cancelButton(h, busy, false, "Done"),
                button(h, {
                  variant: "outline",
                  props: { disabled: busy },
                  onPress: interact(Message.ChangedImportFile()),
                })
                  .attrs({
                    id: Calendar.importChooseId,
                    autofocus: report.available ? undefined : "",
                  })
                  .children("Choose another file"),
                button(h, {
                  props: {
                    disabled: busy || !report.available,
                    focusableWhenDisabled: busy,
                  },
                  onPress: interact(Message.CommittedImport()),
                })
                  .attrs({
                    id: Calendar.importSubmitId,
                    "aria-busy": busy ? "true" : "false",
                    autofocus: report.available ? "" : undefined,
                  })
                  .children(busy ? "Importing…" : "Import events"),
              ),
            )
          : h.form
              .on(
                "submit",
                () => (busy ? undefined : interact(Message.PreviewedFile())),
                { preventDefault: "always" },
              )
              .children(
                field(
                  h,
                  `Calendar file (.ics, up to ${calendarImportLimitLabel})`,
                  h.input
                    .class(inputClassName)
                    .attrs({
                      id: Calendar.fileInput,
                      "data-slot": "input",
                      type: "file",
                      required: "",
                      accept: ".ics,text/calendar",
                      autofocus: "",
                    })
                    .disabled(busy),
                ),
                footer(
                  h,
                  cancelButton(h, busy),
                  submitButton(
                    h,
                    Calendar.importPreviewId,
                    busy ? "Reading…" : "Preview import",
                    busy,
                  ),
                ),
              ),
    }),
  );

const CalendarView = Html.component({
  name: "CalendarView",
  props: Schema.Struct(element.properties),
  model: Schema.Void,
  message: Event,
  events: Event,
}).make({
  init: () => undefined,
  update: { Interacted: ($, event) => $.emit(event) },
  view: (h) =>
    h.props.screen
      ? Screen.match(h.props.screen, {
          Side: ({ navigation }) =>
            calendarNavigation(navigation, "sidebar", h),
          Drawer: ({ navigation }) => drawerView(navigation, h),
          DrawerTrigger: ({ drawer, disabled }) =>
            h.div.class("workspace-drawer-trigger").children(
              button(h, {
                variant: "ghost",
                size: "icon-sm",
                props: { disabled },
                onPress: interact(
                  Calendar.toFolderSheet(Dialog.Message.RequestedOpen()),
                ),
              })
                .attrs({
                  id: Calendar.calendarDrawerId,
                  "aria-label": "Calendars",
                  "aria-expanded": drawer.isOpen ? "true" : "false",
                  "aria-haspopup": "dialog",
                  "aria-controls": drawer.id,
                })
                .children(outlineIcon(h, ["M4 6h16M4 12h16M4 18h16"])),
            ),
          DateControls: (screen) => dateNavigation(screen, h),
          Period: ({ view, date }) =>
            h.span
              .class("calendar-date-range")
              .attr("aria-live", "polite")
              .children(scheduleTitle(view, date)),
          ViewSelect: ({ view, disabled }) =>
            nativeSelect(h, {
              label: "Calendar view",
              showLabel: false,
              options: viewChoices,
              value: view,
              disabled,
              onChange: (value) =>
                interact(
                  Message.ChangedView({
                    view: Calendar.isScheduleView(value) ? value : view,
                  }),
                ),
            }),
          Schedule: (screen) => scheduleView(screen, h),
          Management: (screen) => managementView(screen, h),
          EventEditor: (screen) => eventEditorView(screen, h),
        })
      : h.div,
});

export const register = () => {
  if (customElements.get(element.tag)) return;
  BrowserHost.defineElement(element.tag, CalendarView, {
    props: { screen: null },
  }).pipe(Layer.launch, Effect.runFork);
};

const hosted = <Parent>(
  screen: typeof Screen.Type,
  h: HtmlBuilder<Parent>,
  emit: (message: typeof Message.Type) => NoInfer<Parent>,
  unmount?: NoInfer<Parent>,
) => {
  const host = element.withMessage(h);
  return host([
    h.Key(screen._tag),
    host.Screen(screen),
    host.OnInteracted(({ message }) => emit(message)),
    ...(unmount ? [h.OnUnmount(unmount)] : []),
  ]);
};

export const eventEditor = <Parent>(
  model: Calendar.Model,
  h: HtmlBuilder<Parent>,
  emit: (message: typeof Message.Type) => NoInfer<Parent>,
) =>
  model.editor
    ? hosted(
        Screen.EventEditor({
          editor: model.editor,
          calendars: Calendar.calendarChoices(model).filter(
            ({ subscription }) => !subscription,
          ),
          error: model.error,
          busy: Calendar.busy(model),
          saving: model.request?.kind === "save",
          remindersAvailable: model.week?.remindersAvailable ?? false,
        }),
        h,
        emit,
      )
    : h.empty;

export const view = <Parent>(
  model: Calendar.Model,
  { screenSwitcher }: ScreenSwitcherInputs,
  h: HtmlBuilder<Parent>,
  emit: (message: typeof Message.Type) => NoInfer<Parent>,
) => {
  const render = (screen: typeof Screen.Type, unmount?: Parent) =>
    hosted(screen, h, emit, unmount);
  const current = calendarTimelinePoint(model.now, model.zone);
  const start =
    model.view === "day" ? model.date : Calendar.weekStart(model.date);
  const disabled = Calendar.workspaceBusy(model);
  const busy = Calendar.busy(model);
  const readOnly = model.offlineAccount !== null;
  const calendars = Calendar.calendarChoices(model);
  const navigation = (surface: "sidebar" | "sheet"): Navigation => ({
    date: model.date,
    today: current.day,
    weekStart: model.view === "week" ? start : null,
    selectionRevision: model.sidebarSelectionRevision,
    pickerView: model.sheetPickerView,
    calendarRows: calendars.map((calendar) => ({
      calendar,
      visible: Calendar.calendarIsVisible(model, calendar.id),
      menuOpen: Boolean(
        model.menus[Calendar.menuId({ calendarId: calendar.id, surface })]
          ?.isOpen,
      ),
    })),
    addMenuOpen: Boolean(
      model.menus[Calendar.menuId({ calendarId: null, surface })]?.isOpen,
    ),
    drawer: model.folderSheet,
    readOnly,
    busy,
    disabled,
  });
  const management = model.subscriptionForm
    ? Management.Subscription({
        form: model.subscriptionForm,
        name: Calendar.calendarName(model, model.subscriptionForm.id),
      })
    : model.calendarEditor
      ? Management.Calendar({ editor: model.calendarEditor })
      : model.importing
        ? Management.Import({
            name: Calendar.calendarName(model, model.importing),
            report: model.preview?.report ?? null,
          })
        : null;
  const title = management
    ? Management.match(management, {
        Subscription: ({ form }) =>
          form._tag === "Subscribe"
            ? "Subscribe by URL"
            : "Unsubscribe from calendar",
        Calendar: ({ editor }) =>
          editor.create ? "New calendar" : "Edit calendar",
        Import: ({ name }) => `Import into ${name}`,
      })
    : model.editor
      ? eventEditorTitle(model.editor)
      : "Calendar";
  return workspace(
    {
      className: "workspace-stacked calendar-workspace",
      header: screenHeader(
        {
          screenSwitcher,
          title: "Calendar",
          attributes: [
            h.DataAttribute(
              "calendar-toolbar",
              model.stackedToolbar ? "stacked" : "inline",
            ),
            h.OnMount(mapMessage(Calendar.WatchCalendar(), emit)),
          ],
          navigation: [
            render(
              Screen.DrawerTrigger({ drawer: model.folderSheet, disabled }),
            ),
          ],
          controls: [
            render(Screen.DateControls({ view: model.view, disabled })),
          ],
          viewControls: [
            render(Screen.Period({ view: model.view, date: start })),
          ],
          endControls: [
            render(Screen.ViewSelect({ view: model.view, disabled })),
          ],
          viewControlsBelow: model.stackedToolbar,
        },
        h,
      ),
      sidebar: {
        switcher: screenSwitcher,
        content: render(Screen.Side({ navigation: navigation("sidebar") })),
      },
      list: render(
        Screen.Schedule({
          date: model.date,
          zone: model.zone,
          view: model.view,
          current,
          slotFocus: model.slotFocus,
          week: model.week && {
            incomplete: model.week.incomplete ?? false,
            events: model.week.events.filter(({ calendarId }) =>
              Calendar.calendarIsVisible(model, calendarId),
            ),
          },
          calendars,
          selected: model.selected,
          detailsOpen:
            !model.formDialog.isOpen &&
            !model.deleteDialogOpen &&
            model.request?.kind !== "delete-succeeded",
          deleteDialogOpen: model.deleteDialogOpen,
          deletePending:
            model.request?.kind === "delete" ||
            model.request?.kind === "delete-succeeded",
          deleteSeries: model.deleteSeries,
          deleteError: model.deleteError,
          notice: model.notice,
          error: model.error,
          hasForm: Boolean(management || model.editor),
          disabled,
          busy,
          readOnly,
          loading: model.request?.kind === "load",
          eventUnavailable: model.eventUnavailable,
          coverage: model.coverage,
        }),
      ),
      // Both forms share the shell dialog lifecycle for focus restoration.
      dialog: Dialog.view(
        {
          model: model.formDialog,
          title,
          pending: busy,
          showCloseButton: !busy,
          toParentMessage: (message) =>
            emit(Calendar.toFormDialogMessage(message)),
          content: () =>
            management
              ? render(
                  Screen.Management({
                    form: management,
                    error: model.error,
                    busy,
                  }),
                )
              : eventEditor(model, h, emit),
        },
        h,
      ),
      hasSelection: false,
      sheet: render(
        Screen.Drawer({ navigation: navigation("sheet") }),
        model.folderSheet.isOpen
          ? emit(Calendar.toFolderSheet(Dialog.Message.Unmounted()))
          : undefined,
      ),
    },
    h,
  );
};
