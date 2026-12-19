import { Temporal } from "@js-temporal/polyfill";
import {
  alert,
  button,
  calendarPickerView,
  CalendarPickerView,
  checkbox,
  Dialog,
  DropdownMenu,
  field,
  input,
  nativeSelect,
  textarea,
} from "@orumai/ui";
import { Clock, Effect, Option, Schema, Stream } from "effect";
import { Command, Mount, Submodel, Update } from "foldkit";
import { focus } from "foldkit/dom";
import type { ChildAttribute, HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import { CalendarCoverage, readCalendarWeek } from "./calendar-cache.ts";
import {
  calendarApi,
  CalendarColor,
  defaultCalendarColor,
  CalendarId,
  CalendarEventId,
  CalendarEventTarget,
  CalendarOccurrenceKey,
  CalendarSummary,
  defaultCalendarId,
  defaultCalendarName,
  CalendarDraft,
  CalendarImportReport,
  CalendarFrequency,
  CalendarRepeat,
  calendarImportLimit,
  calendarImportLimitLabel,
  CalendarOccurrence,
  calendarReminderMinutes,
  CalendarWeek,
} from "./calendar-contract.ts";
import {
  calendarDate,
  calendarDays,
  calendarWeekStart,
} from "./calendar-time.ts";
import { calendarSlotTimes } from "./calendar-timeline.ts";
import { Notification } from "./notifications.ts";
import { settingsSectionPath } from "./settings-route.ts";
import { workspaceDrawerMedia } from "./workspace.ts";

const Surface = Schema.Literals(["sidebar", "sheet"]);
export const MenuTarget = Schema.Struct({
  calendarId: Schema.NullOr(CalendarId),
  surface: Surface,
});
type MenuTarget = typeof MenuTarget.Type;
export const menuId = ({ calendarId, surface }: MenuTarget) =>
  `calendar-actions-${surface}-${calendarId ?? "add"}`;
type CalendarAction =
  "create" | "subscribe" | "edit" | "import" | "export" | "unsubscribe";
const menu = DropdownMenu.create<CalendarAction>();

const ImportState = Schema.Struct({
  ics: Schema.String,
  report: CalendarImportReport,
});
const Editor = Schema.Struct({
  id: Schema.String,
  calendarId: CalendarId,
  revision: Schema.NullOr(Schema.String),
  draft: CalendarDraft,
  repeat: Schema.NullOr(CalendarRepeat),
  scope: Schema.Literals(["event", "occurrence", "series"]),
  occurrence: Schema.NullOr(Schema.String),
  fromCreateMenu: Schema.Boolean,
});
export const CalendarEditor = Schema.Struct({
  id: CalendarId,
  create: Schema.Boolean,
  name: Schema.String,
  color: CalendarColor,
});
export const SubscriptionForm = Schema.Union([
  Schema.TaggedStruct("Subscribe", {
    id: CalendarId,
    name: Schema.String,
    url: Schema.String,
  }),
  Schema.TaggedStruct("Unsubscribe", { id: CalendarId }),
]);
const RequestState = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals([
    "load",
    "save",
    "delete",
    "delete-succeeded",
    "preview",
    "import",
    "calendar",
  ]),
});

const ScheduleView = Schema.Literals(["day", "week"]);
export const isScheduleView = Schema.is(ScheduleView);
const stackedToolbarMedia = "(max-width: 52rem)";
export const Slot = Schema.Struct({
  day: Schema.String,
  minute: Schema.Number,
});
export const slotId = ({ day, minute }: typeof Slot.Type) =>
  `calendar-slot-${day}-${minute}`;
export const SelectedEvent = Schema.Struct({
  anchorId: Schema.String,
  event: CalendarOccurrence,
  returnFocus: Schema.optionalKey(Schema.String),
});

export const Coverage = Schema.Literals(CalendarCoverage);
const UncheckedCalendars = Schema.Array(CalendarId);
const isUncheckedCalendars = Schema.is(UncheckedCalendars);
const visibilityKey = (accountId: string) =>
  `orumai.calendar.unchecked.${accountId}`;
const readUncheckedCalendars = (
  accountId: string | null,
): readonly string[] => {
  if (accountId === null) return [];
  try {
    const stored = localStorage.getItem(visibilityKey(accountId));
    const ids: unknown = stored === null ? [] : JSON.parse(stored);
    return isUncheckedCalendars(ids) ? ids : [];
  } catch {
    return [];
  }
};
export const Model = Schema.Struct({
  accountId: Schema.NullOr(Schema.String),
  offlineAccount: Schema.NullOr(Schema.String),
  coverage: Schema.NullOr(Coverage),
  date: Schema.String,
  now: Schema.Int,
  view: ScheduleView,
  stackedToolbar: Schema.Boolean,
  sheetPickerView: CalendarPickerView,
  sidebarSelectionRevision: Schema.Int,
  slotFocus: Schema.NullOr(Slot),
  zone: Schema.String,
  week: Schema.NullOr(CalendarWeek),
  calendars: Schema.Array(CalendarSummary),
  uncheckedCalendarIds: UncheckedCalendars,
  folderSheet: Dialog.Model,
  menus: Schema.Record(Schema.String, DropdownMenu.Model),
  calendarEditor: Schema.NullOr(CalendarEditor),
  subscriptionForm: Schema.NullOr(SubscriptionForm),
  request: Schema.NullOr(RequestState),
  selected: Schema.NullOr(SelectedEvent),
  editor: Schema.NullOr(Editor),
  formDialog: Dialog.Model,
  formReturnFocus: Schema.NullOr(Schema.String),
  deleteDialogOpen: Schema.Boolean,
  deleteError: Schema.NullOr(Schema.String),
  deleteSeries: Schema.Boolean,
  eventUnavailable: Schema.Boolean,
  importing: Schema.NullOr(CalendarId),
  preview: Schema.NullOr(ImportState),
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String),
});
export type Model = typeof Model.Type;
export const hasGlobalEventEditor = (model: Model) =>
  model.editor?.fromCreateMenu === true;
export const creationTitleId = "event-create-title-input";
const eventSubmitId = "calendar-event-submit";
export const calendarSubmitId = "calendar-editor-submit";
export const importPreviewId = "calendar-import-preview-submit";
export const importSubmitId = "calendar-import-submit";
export const importChooseId = "calendar-import-choose";
export const formDialogId = "calendar-form-dialog";
export const deleteDialogId = "calendar-delete-event";
export const calendarTodayId = "calendar-today";
export const calendarDrawerId = "calendar-drawer";
export const editEventId = (series: boolean) =>
  series ? "calendar-edit-series" : "calendar-edit-occurrence";
export const deleteEventId = (series: boolean) =>
  `calendar-delete-event-${series ? "series" : "occurrence"}`;

const today = () => Temporal.Now.plainDateISO();
export const weekStart = (date: string) =>
  calendarWeekStart(calendarDate(date));
export const initial = (accountId: string | null = null): Model => {
  const now = Temporal.Now.instant();
  const zone = Temporal.Now.timeZoneId();
  const date = now.toZonedDateTimeISO(zone).toPlainDate().toString();
  return {
    accountId,
    date,
    offlineAccount: null,
    coverage: null,
    now: now.epochMilliseconds,
    view: globalThis.matchMedia?.(workspaceDrawerMedia).matches
      ? "day"
      : "week",
    stackedToolbar:
      globalThis.matchMedia?.(stackedToolbarMedia).matches ?? false,
    sheetPickerView: calendarPickerView(date),
    sidebarSelectionRevision: 0,
    slotFocus: null,
    zone,
    week: null,
    calendars: [],
    uncheckedCalendarIds: readUncheckedCalendars(accountId),
    folderSheet: Dialog.init({ id: "calendar-folders" }),
    menus: {},
    calendarEditor: null,
    subscriptionForm: null,
    request: null,
    selected: null,
    editor: null,
    formDialog: Dialog.init({ id: formDialogId }),
    formReturnFocus: null,
    deleteDialogOpen: false,
    deleteError: null,
    deleteSeries: false,
    eventUnavailable: false,
    importing: null,
    preview: null,
    error: null,
    notice: null,
  };
};

export const Message = defineMessageUnion({
  Opened: {
    eventId: Schema.optionalKey(CalendarEventId),
    occurrence: Schema.optionalKey(CalendarOccurrenceKey),
    refresh: Schema.Boolean,
  },
  ToggledCalendar: { id: CalendarId, checked: Schema.Boolean },
  ShiftedPeriod: { direction: Schema.Literals([-1, 1]) },
  ChangedView: { view: ScheduleView },
  ChangedToolbarLayout: { stacked: Schema.Boolean },
  SelectedDate: { date: Schema.String },
  SelectedSheetDate: { date: Schema.String },
  BrowsedSheetPicker: { view: CalendarPickerView },
  JumpedToToday: {},
  UpdatedCurrentTime: { now: Schema.Int },
  Retried: {},
  GotFolderSheetMessage: { message: Dialog.Message },
  GotMenuMessage: { target: MenuTarget, message: DropdownMenu.Message },
  ChangedSubscription: {
    field: Schema.Literals(["name", "url"]),
    value: Schema.String,
  },
  SavedSubscription: {},
  SubscriptionRemoved: { request: Schema.String, calendarId: CalendarId },
  DownloadStarted: {},
  ChangedName: { name: Schema.String },
  ChangedColor: { color: CalendarColor },
  SavedCalendar: {},
  OpenedEvent: SelectedEvent.fields,
  ClosedEventDetails: { anchorId: Schema.String },
  NewEvent: Slot.fields,
  OpenedCreate: { useCalendarContext: Schema.Boolean },
  FocusedSlot: { slot: Slot },
  EditEvent: { series: Schema.Boolean },
  ChangedFrequency: { frequency: Schema.NullOr(CalendarFrequency) },
  ChangedRepeatEnd: { until: Schema.String },
  ChangedEventCalendar: { id: CalendarId },
  ChangedText: {
    field: Schema.Literals([
      "title",
      "location",
      "description",
      "start",
      "end",
    ]),
    value: Schema.String,
  },
  ToggledAllDay: { checked: Schema.Boolean },
  ToggledReminder: { checked: Schema.Boolean },
  SavedEvent: {},
  ClosedEventEditor: {},
  GotFormDialogMessage: { message: Dialog.Message },
  RequestedDelete: { series: Schema.Boolean },
  DismissedDeleteDialog: {},
  ClosedDeleteDialog: {},
  ConfirmedDelete: {},
  ChangedImportFile: {},
  PreviewedFile: {},
  CommittedImport: {},
  Loaded: {
    request: Schema.String,
    week: CalendarWeek,
    coverage: Schema.optionalKey(Coverage),
    target: Schema.optionalKey(CalendarEventTarget),
  },
  Previewed: { request: Schema.String, preview: ImportState },
  Imported: { request: Schema.String, report: CalendarImportReport },
  Changed: {
    request: Schema.String,
    notice: Schema.String,
  },
  Deleted: { request: Schema.String },
  CalendarSaved: { request: Schema.String, calendar: CalendarSummary },
  Failed: { request: Schema.String, error: Schema.String },
  SessionExpired: { request: Schema.String },
  OfflineAccessExpired: { request: Schema.String },
  Focused: {},
});
type Message = typeof Message.Type;
export const OutMessage = defineMessageUnion({
  Notify: { notification: Notification },
  SessionExpired: {},
  OfflineAccessExpired: {},
});
export type OutMessage = typeof OutMessage.Type;

class CalendarRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const request = async (
  signal: AbortSignal,
  href: string,
  options?: RequestInit,
) => {
  const response = await fetch(href, { signal, cache: "no-store", ...options });
  if (response.ok) return response;
  const value = await response.json().catch(() => null);
  const error = Schema.decodeUnknownOption(
    Schema.Struct({ error: Schema.String }),
  )(value);
  throw new CalendarRequestError(
    response.status,
    error._tag === "Some"
      ? error.value.error
      : "Calendar is unavailable. Try again.",
  );
};

const jsonRequest = (method: string, body: object): RequestInit => ({
  method,
  body: JSON.stringify(body),
  headers: { "content-type": "application/json", "x-effect-auth-csrf": "1" },
});
const run = <A extends Message>(
  id: string,
  work: (signal: AbortSignal) => Promise<A>,
) =>
  Effect.tryPromise({
    try: work,
    catch: (error) =>
      error instanceof CalendarRequestError
        ? error
        : new CalendarRequestError(
            0,
            "Could not complete the calendar request. Try again.",
          ),
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        error.status === 401
          ? Message.SessionExpired({ request: id })
          : Message.Failed({ request: id, error: error.message }),
      ),
    ),
  );

const LoadWeek = Command.define("LoadCalendarWeek", {
  args: {
    id: Schema.String,
    start: Schema.String,
    zone: Schema.String,
    offlineAccount: Schema.NullOr(Schema.String),
    target: Schema.optionalKey(CalendarEventTarget),
  },
  messages: [
    Message.Loaded,
    Message.SessionExpired,
    Message.OfflineAccessExpired,
    Message.Failed,
  ],
  execute: ({ id, start, zone, target, offlineAccount }) =>
    run(id, async (signal) => {
      if (offlineAccount) {
        const local = await readCalendarWeek(
          offlineAccount,
          start,
          zone,
          target,
        );
        return local
          ? Message.Loaded({
              request: id,
              ...local,
              ...(target ? { target } : {}),
            })
          : Message.OfflineAccessExpired({ request: id });
      }
      const query = new URLSearchParams({ start, timeZone: zone });
      if (target) query.set("eventId", target.eventId);
      if (target?.occurrence) query.set("occurrence", target.occurrence);
      const response = await request(signal, `${calendarApi}?${query}`).catch(
        (error: unknown) => {
          if (
            !target ||
            !(error instanceof CalendarRequestError) ||
            error.status !== 404
          )
            throw error;
          query.delete("eventId");
          query.delete("occurrence");
          return request(signal, `${calendarApi}?${query}`);
        },
      );
      return Message.Loaded({
        request: id,
        week: Schema.decodeUnknownSync(CalendarWeek)(await response.json()),
        ...(target ? { target } : {}),
      });
    }),
});

const SaveEvent = Command.define("SaveCalendarEvent", {
  args: { id: Schema.String, editor: Editor },
  messages: [Message.Changed, Message.SessionExpired, Message.Failed],
  execute: ({ id, editor }) =>
    run(id, async (signal) => {
      const draft = {
        ...editor.draft,
        end: editor.draft.allDay
          ? calendarDays(editor.draft.end, 1)
          : editor.draft.end,
        reminder:
          !editor.draft.allDay &&
          editor.scope !== "occurrence" &&
          editor.draft.reminder,
      };
      await request(
        signal,
        `${calendarApi}/events/${editor.id}`,
        jsonRequest("PUT", {
          revision: editor.revision,
          calendarId: editor.calendarId,
          draft,
          repeat: editor.repeat,
          ...(editor.occurrence !== null
            ? { occurrence: editor.occurrence }
            : {}),
        }),
      );
      return Message.Changed({
        request: id,
        notice: editor.scope === "series" ? "Series saved." : "Event saved.",
      });
    }),
});

const DeleteEvent = Command.define("DeleteCalendarEvent", {
  args: {
    id: Schema.String,
    ...CalendarEventTarget.fields,
    revision: Schema.String,
  },
  messages: [Message.Deleted, Message.SessionExpired, Message.Failed],
  execute: ({ id, eventId, revision, occurrence }) =>
    run(id, async (signal) => {
      const path = `${calendarApi}/events/${eventId}`;
      await request(
        signal,
        occurrence ? `${path}?${new URLSearchParams({ occurrence })}` : path,
        {
          method: "DELETE",
          headers: { "if-match": revision, "x-effect-auth-csrf": "1" },
        },
      );
      return Message.Deleted({ request: id });
    }),
});

export const fileInput = "calendar-import-file";
const ImportFile = Command.define("ImportCalendarFile", {
  args: {
    id: Schema.String,
    calendarId: CalendarId,
    ics: Schema.NullOr(Schema.String),
  },
  messages: [
    Message.Previewed,
    Message.Imported,
    Message.SessionExpired,
    Message.Failed,
  ],
  execute: ({ id, calendarId, ics }) =>
    run(id, async (signal) => {
      const commit = ics !== null;
      let source = ics;
      if (source === null) {
        const input = document.getElementById(fileInput);
        const file =
          input instanceof HTMLInputElement ? input.files?.item(0) : null;
        if (!file || file.size > calendarImportLimit)
          throw new CalendarRequestError(
            400,
            `Choose an .ics file up to ${calendarImportLimitLabel}.`,
          );
        source = await file.text();
      }
      const response = await request(
        signal,
        `${calendarApi}/import${commit ? "" : "/preview"}`,
        jsonRequest("POST", { ics: source, calendarId }),
      );
      const report = Schema.decodeUnknownSync(CalendarImportReport)(
        await response.json(),
      );
      return commit
        ? Message.Imported({ request: id, report })
        : Message.Previewed({ request: id, preview: { ics: source, report } });
    }),
});

const SaveCalendar = Command.define("SaveCalendar", {
  args: {
    request: Schema.String,
    calendarId: CalendarId,
    create: Schema.Boolean,
    name: Schema.String,
    color: CalendarColor,
  },
  messages: [Message.CalendarSaved, Message.SessionExpired, Message.Failed],
  execute: ({ request: id, calendarId, create, name, color }) =>
    run(id, async (signal) => {
      const response = await request(
        signal,
        `${calendarApi}/calendars/${calendarId}`,
        jsonRequest(create ? "POST" : "PUT", { name, color }),
      );
      const calendar = Schema.decodeUnknownSync(CalendarSummary)(
        await response.json(),
      );
      return Message.CalendarSaved({ request: id, calendar });
    }),
});

const SaveSubscription = Command.define("SaveCalendarSubscription", {
  args: { request: Schema.String, form: SubscriptionForm },
  messages: [
    Message.CalendarSaved,
    Message.SubscriptionRemoved,
    Message.SessionExpired,
    Message.Failed,
  ],
  execute: ({ request: id, form }) =>
    run(id, async (signal) => {
      const path = `${calendarApi}/subscriptions/${form.id}`;
      if (form._tag === "Unsubscribe") {
        await request(signal, path, {
          method: "DELETE",
          headers: { "x-effect-auth-csrf": "1" },
        });
        return Message.SubscriptionRemoved({
          request: id,
          calendarId: form.id,
        });
      }
      const response = await request(
        signal,
        path,
        jsonRequest("POST", { name: form.name, url: form.url }),
      );
      const calendar = Schema.decodeUnknownSync(CalendarSummary)(
        await response.json(),
      );
      return Message.CalendarSaved({ request: id, calendar });
    }),
});

const DownloadCalendar = Command.define("DownloadCalendar", {
  args: { id: CalendarId },
  messages: [Message.DownloadStarted],
  execute: ({ id }) =>
    Effect.sync(() => {
      const link = document.createElement("a");
      link.href = `${calendarApi}/export?${new URLSearchParams({ calendarId: id })}`;
      link.download = "";
      document.body.append(link);
      link.click();
      link.remove();
      return Message.DownloadStarted();
    }),
});

const nextCalendarMinute = Effect.gen(function* () {
  const now = yield* Clock.currentTimeMillis;
  yield* Effect.sleep(60_000 - (now % 60_000));
  return yield* Clock.currentTimeMillis;
});

export const WatchCalendar = Mount.defineStream("WatchCalendar", {
  messages: [Message.UpdatedCurrentTime, Message.ChangedToolbarLayout],
  execute: () => {
    const clock = Stream.fromEffect(Clock.currentTimeMillis).pipe(
      Stream.concat(Stream.fromEffectRepeat(nextCalendarMinute)),
      Stream.map((now) => Message.UpdatedCurrentTime({ now })),
    );
    const media = matchMedia(stackedToolbarMedia);
    const layout = Stream.fromEventListener<MediaQueryListEvent>(
      media,
      "change",
    ).pipe(
      Stream.map((event) => event.matches),
      Stream.prepend([media.matches]),
      Stream.map((stacked) => Message.ChangedToolbarLayout({ stacked })),
    );
    return Stream.merge(clock, layout);
  },
});

const FocusEvent = Command.define("FocusCalendarEvent", {
  args: { anchorId: Schema.String },
  messages: [Message.Focused],
  execute: ({ anchorId }) =>
    focus(`#${CSS.escape(anchorId)}`, { preventScroll: true }).pipe(
      Effect.ignore,
      Effect.as(Message.Focused()),
    ),
});

const FocusControl = Command.define("FocusCalendarControl", {
  args: { id: Schema.String },
  messages: [Message.Focused],
  execute: ({ id }) =>
    focus(`#${CSS.escape(id)}`).pipe(
      Effect.ignore,
      Effect.as(Message.Focused()),
    ),
});

const RestoreFormFocus = Command.define("RestoreCalendarFormFocus", {
  args: { id: Schema.String },
  messages: [Message.Focused],
  execute: ({ id }) =>
    focus(`#${CSS.escape(id)}`, { preventScroll: true }).pipe(
      Effect.ignore,
      Effect.andThen(() =>
        document.activeElement === document.body &&
        id !== editEventId(false) &&
        id !== editEventId(true)
          ? focus(`#${calendarTodayId}`, { preventScroll: true })
          : Effect.void,
      ),
      Effect.ignore,
      Effect.as(Message.Focused()),
    ),
});

const FocusAfterDelete = Command.define("FocusCalendarAfterDelete", {
  messages: [Message.Focused],
  execute: focus(`#${calendarTodayId}`, { preventScroll: true }).pipe(
    Effect.ignore,
    Effect.as(Message.Focused()),
  ),
});

const closedForms = {
  editor: null,
  importing: null,
  preview: null,
  calendarEditor: null,
  subscriptionForm: null,
} as const;

const closedPanel = {
  ...closedForms,
  selected: null,
  deleteDialogOpen: false,
  deleteError: null,
  eventUnavailable: false,
} as const;

export const toFormDialogMessage = (message: typeof Dialog.Message.Type) =>
  Message.GotFormDialogMessage({ message });
const foldFormDialog = Update.foldChild({
  update: Dialog.update,
  read: (model: Model) => Option.some(model.formDialog),
  write: (model, formDialog) => ({ ...model, formDialog }),
  toParentMessage: toFormDialogMessage,
  foldOutMessage: () => (model) => ({ model }),
});
const showFormDialog = foldFormDialog(Dialog.Message.RequestedOpen());
const hideFormDialog = foldFormDialog(Dialog.Message.RequestedClose());
export const requestFormClose = toFormDialogMessage(
  Dialog.Message.RequestedClose(),
);

const load = (
  model: Model,
  target?: typeof CalendarEventTarget.Type,
): Update.ReturnWithOutMessage<Model, Message, never> => {
  const id = crypto.randomUUID();
  return {
    model: { ...model, error: null, request: { id, kind: "load" } },
    commands: [
      LoadWeek({
        id,
        start: weekStart(model.date),
        zone: model.zone,
        offlineAccount: model.offlineAccount,
        ...(target ? { target } : {}),
      }),
    ],
  };
};

const focusDatePickers = (model: Model, date: string) => ({
  sheetPickerView: calendarPickerView(date),
  sidebarSelectionRevision: model.sidebarSelectionRevision + 1,
});

export const eventAnchorId = (event: CalendarOccurrence, day: string) =>
  `calendar-event-${day}-${event.id}-${event.occurrence}`;

const navigateDate = (model: Model, date: string) => {
  const next = {
    ...model,
    ...closedPanel,
    date,
    ...focusDatePickers(model, date),
    slotFocus: null,
    notice: null,
  };
  return Update.combine(next, [
    hideFormDialog,
    (next) => {
      if (weekStart(date) !== weekStart(model.date))
        return load({ ...next, week: null });
      return !next.week && !next.request ? load(next) : { model: next };
    },
  ]);
};

export const busy = (model: Model) =>
  model.request !== null && model.request.kind !== "load";
// Global Create isolates the workspace while preserving its return focus target.
export const workspaceBusy = (model: Model) =>
  busy(model) && !hasGlobalEventEditor(model);
const openPanel = (model: Model, panel: Partial<Model>) => ({
  model: { ...model, ...closedPanel, error: null, notice: null, ...panel },
});

const newEventEditor = (
  model: Model,
  {
    day,
    minute,
    calendarId,
    fromCreateMenu = false,
  }: {
    day: string;
    minute: number | null;
    calendarId: string;
    fromCreateMenu?: boolean;
  },
): typeof Editor.Type => ({
  id: crypto.randomUUID(),
  calendarId,
  revision: null,
  repeat: null,
  scope: "event",
  occurrence: null,
  fromCreateMenu,
  draft: {
    title: "",
    location: "",
    description: "",
    allDay: false,
    ...(minute === null
      ? { start: `${day}T09:00`, end: `${day}T10:00` }
      : calendarSlotTimes(day, minute, model.zone)),
    timeZone: model.zone,
    reminder: false,
  },
});

const afterMutation = (model: Model, notice: string | null) =>
  Update.combine(
    {
      ...model,
      ...closedPanel,
      notice,
      formReturnFocus:
        model.editor?.revision && model.formDialog.isOpen
          ? calendarTodayId
          : model.formReturnFocus,
    },
    [hideFormDialog, load],
  );

const finishDelete = (model: Model) => {
  const deletedId = model.selected?.event.id;
  const result = afterMutation(
    {
      ...model,
      week: model.week && {
        ...model.week,
        events: model.week.events.filter((event) => event.id !== deletedId),
      },
    },
    "Event deleted.",
  );
  return {
    ...result,
    commands: [...(result.commands ?? []), FocusAfterDelete()],
  };
};

export const canDeleteEvent = (event: CalendarOccurrence) =>
  event.recurring ? Boolean(event.series) : event.draft !== null;

export const toFolderSheet = (message: typeof Dialog.Message.Type) =>
  Message.GotFolderSheetMessage({ message });
export const closeFolderSheet = () =>
  toFolderSheet(Dialog.Message.RequestedClose());

const foldFolderSheet = Update.foldChild({
  update: Dialog.update,
  read: (model: Model) => Option.some(model.folderSheet),
  write: (model, folderSheet) => ({ ...model, folderSheet }),
  toParentMessage: toFolderSheet,
  foldOutMessage: () => (model) => ({ model }),
});

const menuModel = (model: Model, target: MenuTarget) =>
  model.menus[menuId(target)] ?? DropdownMenu.init({ id: menuId(target) });

const calendarEditorFor = (calendar?: typeof CalendarSummary.Type) => ({
  id: calendar?.id ?? crypto.randomUUID(),
  create: !calendar,
  name: calendar?.name ?? "",
  color: calendar?.color ?? defaultCalendarColor,
});

const openForm = (model: Model, panel: Partial<Model>, returnFocus: string) => {
  const next = openPanel(model, {
    ...panel,
    formReturnFocus: returnFocus,
  }).model;
  return model.folderSheet.isOpen
    ? foldFolderSheet(next, Dialog.Message.RequestedClose())
    : showFormDialog(next);
};

const updateFormDialog = (
  model: Model,
  message: typeof Dialog.Message.Type,
) => {
  if (message._tag === "RequestedClose" && busy(model)) return { model };
  if (
    message._tag === "CompletedCloseDialog" &&
    !model.formDialog.isOpen &&
    model.formReturnFocus
  )
    return {
      model: { ...model, formReturnFocus: null },
      commands: [RestoreFormFocus({ id: model.formReturnFocus })],
    };

  const result = foldFormDialog(model, message);
  return model.formDialog.isOpen && !result.model.formDialog.isOpen
    ? {
        ...result,
        model: {
          ...result.model,
          ...closedForms,
          error: null,
          formReturnFocus:
            message._tag === "RequestedClose" ? model.formReturnFocus : null,
        },
      }
    : result;
};

const foldMenu = Update.foldChildAt({
  update: menu.update,
  readAt: (model: Model, target: MenuTarget) =>
    Option.some(menuModel(model, target)),
  writeAt: (model, target, child) => ({
    ...model,
    menus: { ...model.menus, [menuId(target)]: child },
  }),
  toParentMessage: (target, message) =>
    Message.GotMenuMessage({ target, message }),
  foldOutMessage:
    (target: MenuTarget) =>
    ({ value }: { value: CalendarAction }): Update.Step<Model, Message> =>
    (model) => {
      if (model.offlineAccount || busy(model)) return { model };
      const returnFocus =
        target.surface === "sheet"
          ? calendarDrawerId
          : DropdownMenu.buttonId(menuId(target));
      if (value === "create")
        return openForm(
          model,
          { calendarEditor: calendarEditorFor() },
          returnFocus,
        );
      if (value === "subscribe")
        return openForm(
          model,
          {
            subscriptionForm: {
              _tag: "Subscribe",
              id: crypto.randomUUID(),
              name: "",
              url: "",
            },
          },
          returnFocus,
        );
      const calendar = calendarChoices(model).find(
        ({ id }) => id === target.calendarId,
      );
      if (!calendar) return { model };
      if (value === "export")
        return { model, commands: [DownloadCalendar({ id: calendar.id })] };
      if (calendar.subscription && value === "import") return { model };
      return openForm(
        model,
        value === "edit"
          ? { calendarEditor: calendarEditorFor(calendar) }
          : value === "unsubscribe"
            ? { subscriptionForm: { _tag: "Unsubscribe", id: calendar.id } }
            : { importing: calendar.id },
        returnFocus,
      );
    },
});

const updateFolderSheet = (
  model: Model,
  message: typeof Dialog.Message.Type,
) => {
  if (message._tag !== "RequestedClose") return foldFolderSheet(model, message);
  const menuSteps = [
    null,
    ...calendarChoices(model).map(({ id }) => id),
  ].flatMap((calendarId) => {
    const target = { calendarId, surface: "sheet" } as const;
    return model.menus[menuId(target)]?.isOpen
      ? [foldMenu(target, DropdownMenu.Message.Closed({}))]
      : [];
  });
  return Update.combine(model, [...menuSteps, foldFolderSheet(message)]);
};

const beginImport = (model: Model, ics: string | null) => {
  if (!model.importing) return { model };
  const id = crypto.randomUUID();
  return {
    model: {
      ...model,
      error: null,
      request: {
        id,
        kind: ics === null ? ("preview" as const) : ("import" as const),
      },
    },
    commands: [
      FocusControl({ id: ics === null ? importPreviewId : importSubmitId }),
      ImportFile({ id, calendarId: model.importing, ics }),
    ],
  };
};

export const update = (
  model: Model,
  message: Message,
): Update.ReturnWithOutMessage<Model, Message, OutMessage> =>
  Message.match<Update.ReturnWithOutMessage<Model, Message, OutMessage>>(
    message,
    {
      Opened: ({ eventId, occurrence, refresh }) => {
        if (busy(model)) return { model };
        const next = { ...model, ...closedPanel };
        return Update.combine(next, [
          hideFormDialog,
          (next) =>
            eventId || refresh || (!next.week && !next.request)
              ? load(
                  next,
                  eventId
                    ? { eventId, ...(occurrence ? { occurrence } : {}) }
                    : undefined,
                )
              : { model: next },
        ]);
      },
      ToggledCalendar: ({ id, checked }) => {
        if (
          model.accountId === null ||
          checked === calendarIsVisible(model, id)
        )
          return { model };
        const uncheckedCalendarIds = checked
          ? model.uncheckedCalendarIds.filter(
              (uncheckedId) => uncheckedId !== id,
            )
          : [...model.uncheckedCalendarIds, id];
        try {
          localStorage.setItem(
            visibilityKey(model.accountId),
            JSON.stringify(uncheckedCalendarIds),
          );
        } catch {
          // The selection still applies in this tab.
        }
        return {
          model: {
            ...model,
            uncheckedCalendarIds,
            selected:
              !checked && model.selected?.event.calendarId === id
                ? null
                : model.selected,
          },
        };
      },
      ShiftedPeriod: ({ direction }) =>
        busy(model)
          ? { model }
          : navigateDate(
              model,
              calendarDays(
                model.date,
                direction * (model.view === "week" ? 7 : 1),
              ),
            ),
      ChangedView: ({ view }) =>
        busy(model) || model.view === view
          ? { model }
          : {
              model: {
                ...model,
                view,
                slotFocus: null,
                selected: null,
                deleteError: null,
              },
            },
      ChangedToolbarLayout: ({ stacked }) => ({
        model: { ...model, stackedToolbar: stacked },
      }),
      SelectedDate: ({ date }) =>
        busy(model) ? { model } : navigateDate(model, date),
      SelectedSheetDate: ({ date }) =>
        busy(model) || !model.folderSheet.isOpen
          ? { model }
          : Update.combine(model, [
              (model) => navigateDate(model, date),
              (model) =>
                updateFolderSheet(model, Dialog.Message.RequestedClose()),
            ]),
      BrowsedSheetPicker: ({ view }) =>
        busy(model) || !model.folderSheet.isOpen
          ? { model }
          : { model: { ...model, sheetPickerView: view } },
      JumpedToToday: () =>
        busy(model) ? { model } : navigateDate(model, today().toString()),
      UpdatedCurrentTime: ({ now }) => {
        const next = { ...model, now };
        return !model.request &&
          !model.formDialog.isOpen &&
          !hasGlobalEventEditor(model) &&
          !model.deleteDialogOpen &&
          Math.floor(now / 60_000) !== Math.floor(model.now / 60_000) &&
          model.calendars.some((calendar) => calendar.subscription)
          ? load(next)
          : { model: next };
      },
      Retried: () =>
        busy(model)
          ? { model }
          : Update.combine({ ...model, ...closedPanel }, [
              hideFormDialog,
              load,
            ]),
      GotFolderSheetMessage: ({ message }) =>
        Update.combine(model, [
          (model) => updateFolderSheet(model, message),
          (model) =>
            message._tag === "CompletedCloseDialog" &&
            !model.folderSheet.isOpen &&
            !model.formDialog.isOpen &&
            (model.calendarEditor || model.importing || model.subscriptionForm)
              ? showFormDialog(model)
              : { model },
        ]),
      GotMenuMessage: ({ target, message }) => foldMenu(model, target, message),
      ChangedSubscription: ({ field, value }) =>
        model.subscriptionForm?._tag !== "Subscribe" || busy(model)
          ? { model }
          : {
              model: {
                ...model,
                subscriptionForm: { ...model.subscriptionForm, [field]: value },
              },
            },
      SavedSubscription: () => {
        if (!model.subscriptionForm || busy(model)) return { model };
        const id = crypto.randomUUID();
        return {
          model: { ...model, error: null, request: { id, kind: "calendar" } },
          commands: [
            FocusControl({ id: calendarSubmitId }),
            SaveSubscription({ request: id, form: model.subscriptionForm }),
          ],
        };
      },
      DownloadStarted: () => ({ model }),
      ChangedName: ({ name }) =>
        !model.calendarEditor || busy(model)
          ? { model }
          : {
              model: {
                ...model,
                calendarEditor: { ...model.calendarEditor, name },
              },
            },
      ChangedColor: ({ color }) =>
        !model.calendarEditor || busy(model)
          ? { model }
          : {
              model: {
                ...model,
                calendarEditor: { ...model.calendarEditor, color },
              },
            },
      SavedCalendar: () => {
        const editor = model.calendarEditor;
        if (!editor || busy(model)) return { model };
        const id = crypto.randomUUID();
        return {
          model: { ...model, error: null, request: { id, kind: "calendar" } },
          commands: [
            FocusControl({ id: calendarSubmitId }),
            SaveCalendar({
              request: id,
              calendarId: editor.id,
              create: editor.create,
              name: editor.name,
              color: editor.color,
            }),
          ],
        };
      },
      OpenedEvent: ({ anchorId, event }) =>
        busy(model) ||
        model.deleteDialogOpen ||
        model.selected?.anchorId === anchorId
          ? { model }
          : {
              model: {
                ...model,
                selected: { anchorId, event },
                deleteError: null,
              },
            },
      ClosedEventDetails: ({ anchorId }) =>
        model.selected?.anchorId !== anchorId ||
        model.editor ||
        model.deleteDialogOpen
          ? { model }
          : {
              model: { ...model, selected: null },
              commands: [FocusEvent({ anchorId })],
            },
      NewEvent: ({ day, minute }) =>
        busy(model) || model.offlineAccount
          ? { model }
          : openForm(
              model,
              {
                editor: newEventEditor(model, {
                  day,
                  minute,
                  calendarId: newEventCalendar(model),
                }),
              },
              slotId({ day, minute }),
            ),
      OpenedCreate: ({ useCalendarContext }) => {
        if (busy(model) || model.offlineAccount) return { model };
        const result = openPanel(model, {
          editor: newEventEditor(model, {
            day: useCalendarContext ? model.date : today().toString(),
            minute: null,
            calendarId: useCalendarContext
              ? newEventCalendar(model)
              : defaultCalendarId,
            fromCreateMenu: true,
          }),
        });
        return !model.week && !model.request ? load(result.model) : result;
      },
      FocusedSlot: ({ slot }) => ({
        model: { ...model, slotFocus: slot },
        commands: [FocusControl({ id: slotId(slot) })],
      }),
      EditEvent: ({ series }) => {
        const selected = model.selected;
        const event = selected?.event;
        const draft = series ? event?.series?.draft : event?.draft;
        if (!selected || !event || !draft || busy(model)) return { model };
        return openForm(
          model,
          {
            selected: { ...selected, returnFocus: editEventId(series) },
            editor: {
              id: event.id,
              calendarId: event.calendarId,
              revision: event.revision,
              draft: draft.allDay
                ? { ...draft, end: calendarDays(draft.end, -1) }
                : draft,
              repeat: series ? (event.series?.repeat ?? null) : null,
              scope: series
                ? "series"
                : event.recurring
                  ? "occurrence"
                  : "event",
              occurrence: !series && event.recurring ? event.occurrence : null,
              fromCreateMenu: false,
            },
          },
          editEventId(series),
        );
      },
      ChangedEventCalendar: ({ id }) =>
        !model.editor || busy(model) || model.editor.scope === "occurrence"
          ? { model }
          : {
              model: { ...model, editor: { ...model.editor, calendarId: id } },
            },
      ChangedFrequency: ({ frequency }) => {
        const editor = model.editor;
        if (!editor || busy(model) || editor.scope === "occurrence")
          return { model };
        const repeat = frequency
          ? { frequency, until: editor.repeat?.until ?? null }
          : null;
        return { model: { ...model, editor: { ...editor, repeat } } };
      },
      ChangedRepeatEnd: ({ until }) => {
        const editor = model.editor;
        if (!editor?.repeat || busy(model)) return { model };
        return {
          model: {
            ...model,
            editor: {
              ...editor,
              repeat: { ...editor.repeat, until: until || null },
            },
          },
        };
      },
      ChangedText: ({ field, value }) => {
        const editor = model.editor;
        if (!editor || busy(model)) return { model };
        return {
          model: {
            ...model,
            editor: { ...editor, draft: { ...editor.draft, [field]: value } },
          },
        };
      },
      ToggledAllDay: ({ checked: allDay }) => {
        const editor = model.editor;
        if (!editor || busy(model) || editor.draft.allDay === allDay)
          return { model };
        const draft = editor.draft;
        const start = draft.start.slice(0, 10);
        const end = draft.end.slice(0, 10);
        return {
          model: {
            ...model,
            editor: {
              ...editor,
              draft: {
                ...draft,
                allDay,
                reminder: false,
                start: allDay ? start : `${start}T09:00`,
                end: allDay ? end : `${end}T10:00`,
                timeZone: draft.timeZone || model.zone,
              },
            },
          },
        };
      },
      ToggledReminder: ({ checked }) => {
        const editor = model.editor;
        if (!editor || busy(model)) return { model };
        return {
          model: {
            ...model,
            editor: {
              ...editor,
              draft: { ...editor.draft, reminder: checked },
            },
          },
        };
      },
      SavedEvent: () => {
        if (!model.editor || busy(model)) return { model };
        const id = crypto.randomUUID();
        return {
          model: { ...model, error: null, request: { id, kind: "save" } },
          commands: [
            FocusControl({ id: eventSubmitId }),
            SaveEvent({ id, editor: model.editor }),
          ],
        };
      },
      ClosedEventEditor: () =>
        busy(model)
          ? { model }
          : hasGlobalEventEditor(model)
            ? { model: { ...model, editor: null, error: null } }
            : updateFormDialog(model, Dialog.Message.RequestedClose()),
      GotFormDialogMessage: ({ message }) => updateFormDialog(model, message),
      RequestedDelete: ({ series }) => {
        const selected = model.selected;
        if (
          !selected ||
          !canDeleteEvent(selected.event) ||
          busy(model) ||
          model.deleteDialogOpen
        )
          return { model };
        return {
          model: {
            ...model,
            deleteDialogOpen: true,
            selected: { ...selected, returnFocus: deleteEventId(series) },
            deleteError: null,
            deleteSeries: series,
          },
        };
      },
      DismissedDeleteDialog: () => ({
        model: busy(model) ? model : { ...model, deleteDialogOpen: false },
      }),
      ClosedDeleteDialog: () =>
        !model.deleteDialogOpen && model.request?.kind === "delete-succeeded"
          ? finishDelete(model)
          : { model },
      ConfirmedDelete: () => {
        const event = model.selected?.event;
        if (
          !model.deleteDialogOpen ||
          !event ||
          !canDeleteEvent(event) ||
          busy(model)
        )
          return { model };
        const id = crypto.randomUUID();
        return {
          model: {
            ...model,
            deleteError: null,
            request: { id, kind: "delete" },
          },
          commands: [
            DeleteEvent({
              id,
              eventId: event.id,
              revision: event.revision,
              ...(event.recurring && !model.deleteSeries
                ? { occurrence: event.occurrence }
                : {}),
            }),
          ],
        };
      },
      ChangedImportFile: () =>
        busy(model)
          ? { model }
          : {
              model: { ...model, preview: null, error: null },
              commands: [FocusControl({ id: fileInput })],
            },
      PreviewedFile: () => (busy(model) ? { model } : beginImport(model, null)),
      CommittedImport: () =>
        !model.preview || busy(model)
          ? { model }
          : beginImport(model, model.preview.ics),
      Loaded: ({ request, week, target, coverage }) => {
        if (request !== model.request?.id) return { model };
        const { focusedDate } = week;
        const event =
          target &&
          week.events.find(
            (item) =>
              item.id === target.eventId &&
              (!target.occurrence || item.occurrence === target.occurrence),
          );
        const eventUnavailable = Boolean(target && !(event && focusedDate));
        const selected = model.selected;
        const refreshed =
          selected &&
          !target &&
          calendarFor(model, selected.event.calendarId)?.subscription
            ? (week.events.find(
                ({ id, occurrence, start }) =>
                  id === selected.event.id &&
                  occurrence === selected.event.occurrence &&
                  start === selected.event.start,
              ) ?? null)
            : undefined;
        return {
          model: {
            ...model,
            week,
            coverage: coverage ?? model.coverage,
            calendars: week.calendars,
            request: null,
            eventUnavailable,
            ...(eventUnavailable ? { selected: null } : {}),
            ...(refreshed !== undefined && selected
              ? { selected: refreshed && { ...selected, event: refreshed } }
              : {}),
            ...(event && focusedDate
              ? {
                  date: focusedDate,
                  ...focusDatePickers(model, focusedDate),
                  slotFocus: null,
                  selected: {
                    anchorId: calendarIsVisible(model, event.calendarId)
                      ? eventAnchorId(event, focusedDate)
                      : calendarTodayId,
                    event,
                  },
                }
              : {}),
          },
        };
      },
      Previewed: ({ request, preview }) =>
        request !== model.request?.id
          ? { model }
          : {
              model: { ...model, preview, request: null },
              commands: [
                FocusControl({
                  id: preview.report.available
                    ? importSubmitId
                    : importChooseId,
                }),
              ],
            },
      Imported: ({ request, report }) =>
        request !== model.request?.id
          ? { model }
          : afterMutation(
              model,
              `Imported ${report.imported} events and series.`,
            ),
      Changed: ({ request, notice }) =>
        request !== model.request?.id
          ? { model }
          : afterMutation(model, notice),
      Deleted: ({ request }) => {
        if (request !== model.request?.id || model.request.kind !== "delete")
          return { model };
        return model.deleteDialogOpen
          ? {
              model: {
                ...model,
                deleteDialogOpen: false,
                request: { id: request, kind: "delete-succeeded" },
              },
            }
          : finishDelete(model);
      },
      CalendarSaved: ({ request, calendar }) => {
        if (request !== model.request?.id) return { model };
        const subscribed = model.subscriptionForm?._tag === "Subscribe";
        const created = subscribed || model.calendarEditor?.create === true;
        const calendars = created
          ? [...model.calendars, calendar]
          : model.calendars.map((entry) =>
              entry.id === calendar.id ? calendar : entry,
            );
        const next = { ...model, calendars };
        if (subscribed)
          return {
            ...afterMutation(next, null),
            outMessage: OutMessage.Notify({
              notification: {
                key: `calendar-subscription-${calendar.id}`,
                variant: "Success",
                title: "Subscribed to calendar.",
              },
            }),
          };
        return afterMutation(
          next,
          created ? "Calendar created." : "Calendar updated.",
        );
      },
      SubscriptionRemoved: ({ request, calendarId }) => {
        if (request !== model.request?.id) return { model };
        return afterMutation(
          {
            ...model,
            calendars: model.calendars.filter(({ id }) => id !== calendarId),
            week: model.week && {
              ...model.week,
              events: model.week.events.filter(
                (event) => event.calendarId !== calendarId,
              ),
            },
          },
          "Calendar unsubscribed.",
        );
      },
      Failed: ({ request, error }) => {
        if (request !== model.request?.id) return { model };
        return model.request.kind === "delete" && model.deleteDialogOpen
          ? { model: { ...model, request: null, deleteError: error } }
          : { model: { ...model, request: null, error } };
      },
      OfflineAccessExpired: ({ request }) =>
        request === model.request?.id
          ? { model, outMessage: OutMessage.OfflineAccessExpired() }
          : { model },
      SessionExpired: ({ request }) =>
        request !== model.request?.id
          ? { model }
          : {
              model: { ...model, request: null },
              outMessage: OutMessage.SessionExpired(),
            },
      Focused: () => ({ model }),
    },
  );

type H = HtmlBuilder<Message>;

const blankCalendar: typeof CalendarSummary.Type = {
  id: defaultCalendarId,
  name: defaultCalendarName,
  color: defaultCalendarColor,
};
export const calendarChoices = (model: Model) =>
  model.calendars.length ? model.calendars : [blankCalendar];
const calendarFor = (model: Model, id: string) =>
  calendarChoices(model).find((calendar) => calendar.id === id);
export const calendarIsVisible = (model: Model, id: string) =>
  !model.uncheckedCalendarIds.includes(id);
const newEventCalendar = (model: Model) => {
  const writable = calendarChoices(model).filter(
    ({ id, subscription }) => !subscription && calendarIsVisible(model, id),
  );
  return (
    (writable.length === 1 ? writable[0]?.id : undefined) ?? defaultCalendarId
  );
};

export const calendarName = (model: Model, id: string) =>
  calendarFor(model, id)?.name ?? "Calendar";

const calendarOptions = (model: Model) =>
  calendarChoices(model)
    .filter(({ subscription }) => !subscription)
    .map((calendar) => ({
      value: calendar.id,
      label: calendar.name,
    }));

const formError = (model: Model, h: H) =>
  alert({ message: model.error, severity: "error", announcement: "alert" }, h);

const isFrequency = Schema.is(CalendarFrequency);
const repeatOptions = [
  { label: "Does not repeat", value: "" },
  { label: "Daily", value: "daily" },
  { label: "Weekly", value: "weekly" },
  { label: "Monthly", value: "monthly" },
];

const eventEditorContent = (
  model: Model,
  h: H,
  initialFocus: ReadonlyArray<ChildAttribute>,
) => {
  const editor = model.editor!;
  const { draft } = editor;
  const disabled = busy(model);
  const saving = model.request?.kind === "save";
  const save = button(
    {
      type: "submit",
      disabled,
      attributes: [h.Id(eventSubmitId), h.AriaBusy(saving)],
      focusableWhenDisabled: saving,
      children: [
        saving
          ? "Saving…"
          : editor.scope === "series"
            ? "Save series"
            : "Save event",
      ],
    },
    h,
  );
  const cancel = button(
    {
      variant: "outline",
      disabled,
      onClick: Message.ClosedEventEditor(),
      children: ["Cancel"],
    },
    h,
  );
  const draftInput = (
    label: string,
    key: "title" | "location" | "start" | "end",
    type: "text" | "date" | "datetime-local",
  ) =>
    field(
      label,
      input(
        [
          h.Type(type),
          h.Value(draft[key]),
          h.Required(key !== "location"),
          h.Disabled(disabled),
          h.OnInput((value) => Message.ChangedText({ field: key, value })),
          ...(key === "title"
            ? [
                h.Maxlength(250),
                ...(editor.fromCreateMenu ? [h.Id(creationTitleId)] : []),
                ...initialFocus,
              ]
            : []),
          ...(key === "location" ? [h.Maxlength(500)] : []),
          ...(type === "datetime-local" ? [h.Step("1")] : []),
        ],
        h,
      ),
      h,
    );
  return [
    formError(model, h),
    h.form(
      [h.OnSubmit(Message.SavedEvent())],
      [
        draftInput("Title", "title", "text"),
        nativeSelect(
          {
            label: "Calendar",
            value: editor.calendarId,
            options: calendarOptions(model),
            disabled: disabled || editor.scope === "occurrence",
            onChange: (id) => Message.ChangedEventCalendar({ id }),
          },
          h,
        ),
        checkbox(
          {
            id: "calendar-event-all-day",
            label: "All day",
            checked: draft.allDay,
            disabled,
            onToggle: (checked) => Message.ToggledAllDay({ checked }),
          },
          h,
        ),
        h.div(
          [h.Class("calendar-form-dates")],
          [
            draftInput(
              draft.allDay
                ? "First day"
                : editor.scope === "series"
                  ? "Series starts"
                  : "Starts",
              "start",
              draft.allDay ? "date" : "datetime-local",
            ),
            draftInput(
              draft.allDay ? "Last day" : "Ends",
              "end",
              draft.allDay ? "date" : "datetime-local",
            ),
          ],
        ),
        ...(draft.allDay
          ? []
          : [h.p([h.Class("calendar-muted")], [draft.timeZone])]),
        ...(editor.scope === "occurrence"
          ? []
          : [
              nativeSelect(
                {
                  label: "Repeat",
                  value: editor.repeat?.frequency ?? "",
                  options: repeatOptions,
                  disabled,
                  onChange: (value) =>
                    Message.ChangedFrequency({
                      frequency: isFrequency(value) ? value : null,
                    }),
                },
                h,
              ),
              ...(editor.repeat
                ? [
                    field(
                      "Repeat until (optional)",
                      input(
                        [
                          h.Type("date"),
                          h.Value(editor.repeat.until ?? ""),
                          h.Disabled(disabled),
                          h.Min(draft.start.slice(0, 10)),
                          h.OnInput((until) =>
                            Message.ChangedRepeatEnd({ until }),
                          ),
                        ],
                        h,
                      ),
                      h,
                    ),
                  ]
                : []),
            ]),
        draftInput("Location", "location", "text"),
        field(
          "Notes",
          textarea(
            [
              h.Value(draft.description),
              h.Maxlength(8000),
              h.Disabled(disabled),
              h.OnInput((value) =>
                Message.ChangedText({ field: "description", value }),
              ),
            ],
            h,
          ),
          h,
        ),
        ...(draft.allDay || editor.scope === "occurrence"
          ? []
          : [
              checkbox(
                {
                  id: "calendar-event-reminder",
                  label: `Remind me ${calendarReminderMinutes} minutes before`,
                  checked: draft.reminder,
                  disabled,
                  onToggle: (checked) => Message.ToggledReminder({ checked }),
                },
                h,
              ),
              ...(!model.week?.remindersAvailable
                ? [
                    h.p(
                      [h.Class("calendar-muted")],
                      [
                        "Set up notifications on a device in ",
                        h.a(
                          [
                            h.Href(settingsSectionPath("notifications")),
                            h.OnClick(Message.ClosedEventEditor()),
                          ],
                          ["Settings → Notifications"],
                        ),
                        ".",
                      ],
                    ),
                  ]
                : []),
            ]),
        Dialog.footer([cancel, save], h),
      ],
    ),
  ];
};

export const createView = Submodel.defineView(
  (model: Model, initialFocus: ReadonlyArray<ChildAttribute>, h: H) =>
    hasGlobalEventEditor(model)
      ? h.div(
          [h.Class("calendar-form-content")],
          eventEditorContent(model, h, initialFocus),
        )
      : h.empty,
);

export const eventEditorTitle = (editor: typeof Editor.Type) =>
  editor.scope === "series"
    ? "Edit series"
    : editor.scope === "occurrence"
      ? "Edit occurrence"
      : editor.revision
        ? "Edit event"
        : "New event";

export const editorView = Submodel.defineView(
  (model: Model, initialFocus: ReadonlyArray<ChildAttribute>, h: H) =>
    model.editor
      ? h.div(
          [h.Class("calendar-form-content")],
          eventEditorContent(model, h, initialFocus),
        )
      : h.empty,
);
