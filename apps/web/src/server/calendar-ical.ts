import { Temporal } from "@js-temporal/polyfill";
import { Schema } from "effect";
import ICAL from "ical.js";
import {
  calendarImportLimit,
  calendarReminderMinutes,
  type CalendarDraft,
  type CalendarOccurrence,
  type CalendarRepeat,
} from "../calendar-contract.ts";
import {
  calendarDate,
  calendarDays,
  calendarInstant,
  calendarTimeZone,
  calendarDraftTimes,
} from "../calendar-time.ts";
import { PersonEmail } from "../people-contract.ts";

const calendarTimeZoneProperty = "x-oneapp-timezone";
const calendarReminderProperty = "x-oneapp-reminder";
const calendarReminderPausedProperty = "x-oneapp-reminder-paused";
const recurringProperties = ["rrule", "rdate", "exdate"];
const dateProperties = ["dtstart", "dtend", "recurrence-id", "rdate", "exdate"];
const utc = ICAL.Timezone.utcTimezone;
const floating = ICAL.Timezone.localTimezone;
// Each stored series carries its own calendar wrapper and time zones.
const normalizedImportLimit = calendarImportLimit * 4;
const recurrenceExpansionLimit = 25_000;

const newCalendar = () => {
  const calendar = new ICAL.Component("vcalendar");
  calendar.addPropertyWithValue("version", "2.0");
  calendar.addPropertyWithValue("prodid", "-//Orumai//Calendar//EN");
  return calendar;
};

const parseCalendar = (ics: string) => {
  const calendar = new ICAL.Component(ICAL.parse(ics));
  if (calendar.name !== "vcalendar")
    throw new Error(
      "Choose an iCalendar (.ics) file containing a single calendar.",
    );
  return calendar;
};

const withTimeZones = (calendar: ICAL.Component) => {
  const lookup = calendar.getTimeZoneByID.bind(calendar);
  const zones = new Map<string, ICAL.Timezone>();
  // Resolve a missing VTIMEZONE through the runtime's IANA data. Keep the
  // fallback local to this calendar so one import cannot affect another.
  calendar.getTimeZoneByID = (id) => {
    const embedded = lookup(id);
    if (embedded) return embedded;
    const cached = zones.get(id);
    if (cached) return cached;
    const timeZone = calendarTimeZone(id);
    const zone = new ICAL.Timezone({ tzid: id });
    zone.utcOffset = (time) => {
      const local = Temporal.PlainDateTime.from(time.toString());
      const zoned = local.toZonedDateTime(timeZone);
      if (zoned.toPlainDateTime().equals(local))
        return zoned.offsetNanoseconds / 1_000_000_000;
      return (
        (local.toZonedDateTime("UTC").epochMilliseconds -
          zoned.epochMilliseconds) /
        1000
      );
    };
    zones.set(id, zone);
    return zone;
  };
  return calendar;
};

const textProperty = (component: ICAL.Component, key: string) => {
  const value = component.getFirstPropertyValue(key);
  return typeof value === "string" ? value : "";
};

const timeZonesUsed = (events: readonly ICAL.Component[]) =>
  new Set(
    events.flatMap((event) =>
      event.getAllProperties().flatMap((property) => {
        const id = property.getParameter("tzid");
        return typeof id === "string" ? [id] : [];
      }),
    ),
  );

const cancelled = (event: ICAL.Component) =>
  textProperty(event, "status").toUpperCase() === "CANCELLED";

const serialized = (calendar: ICAL.Component) => calendar.toString() + "\r\n";

const seriesFor = (calendar: ICAL.Component) => {
  const members = calendar.getAllSubcomponents("vevent");
  const masters = members.filter(
    (member) => !member.hasProperty("recurrence-id"),
  );
  if (masters.length !== 1)
    throw new Error("Expected one event or recurring series.");
  const master = masters[0]!;
  const exceptions = members.filter((member) => member !== master);
  return {
    master,
    exceptions,
    recurring:
      exceptions.length > 0 ||
      recurringProperties.some((name) => master.hasProperty(name)),
  };
};

const instantFor = (time: ICAL.Time, timeZone: string) =>
  time.zone === floating
    ? calendarInstant(time.toString(), timeZone)
    : Temporal.Instant.fromEpochMilliseconds(time.toUnixTime() * 1000);

const keyFor = (time: ICAL.Time, timeZone: string) =>
  time.isDate ? time.toString() : instantFor(time, timeZone).toString();

// Floating recurrences use their wall time as their identity on every device.
const occurrenceKey = (time: ICAL.Time) =>
  time.zone === floating ? time.toString() : keyFor(time, "UTC");

const recurrenceExclusions = (event: ICAL.Event) =>
  event.component
    .getAllProperties("exdate")
    .flatMap((property) =>
      property
        .getValues()
        .filter((value): value is ICAL.Time => value instanceof ICAL.Time),
    );

const validateSeries = (calendar: ICAL.Component) => {
  const { master, exceptions, recurring } = seriesFor(calendar);
  const event = new ICAL.Event(master, { exceptions: [] });
  if (calendar.getFirstPropertyValue("method") || master.hasProperty("exrule"))
    throw new Error("Scheduling messages and EXRULE are unsupported.");
  const ruleProperties = master.getAllProperties("rrule");
  if (ruleProperties.length > 1) throw new Error("Multiple recurrence rules.");
  for (const property of ruleProperties) {
    const rule = property.getFirstValue();
    if (
      !(rule instanceof ICAL.Recur) ||
      !["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(rule.freq ?? "") ||
      rule.interval < 1 ||
      rule.interval > 366 ||
      ["BYHOUR", "BYMINUTE", "BYSECOND"].some((part) => part in rule.parts)
    ) {
      throw new Error("This recurrence frequency is unsupported.");
    }
  }
  const seenExceptions = new Set<string>();
  for (const component of [master, ...exceptions]) {
    for (const name of dateProperties) {
      for (const property of component.getAllProperties(name)) {
        for (const time of property.getValues()) {
          if (!(time instanceof ICAL.Time))
            throw new Error("This date or recurrence period is unsupported.");
          keyFor(time, "UTC");
        }
      }
    }
    if (component !== master) {
      const recurrence = component.getFirstProperty("recurrence-id")!;
      if (recurrence.getParameter("range"))
        throw new Error(
          "Changes to this and future occurrences are unsupported.",
        );
      const time = recurrence.getFirstValue() as ICAL.Time;
      if (!event.startDate || time.isDate !== event.startDate.isDate)
        throw new Error("The exception date does not match the series.");
      const key = keyFor(time, "UTC");
      if (seenExceptions.has(key))
        throw new Error("Duplicate recurrence exception.");
      seenExceptions.add(key);
      if (cancelled(component) && !component.hasProperty("dtstart")) continue;
    }
    const item = new ICAL.Event(component, { exceptions: [] });
    if (!item.startDate || item.startDate.isDate !== item.endDate.isDate)
      throw new Error("The event dates are invalid.");
    const start = keyFor(item.startDate, "UTC");
    const end = keyFor(item.endDate, "UTC");
    if (end < start || (item.startDate.isDate && end === start))
      throw new Error("The event dates are invalid.");
  }
  if (recurring && !cancelled(master)) event.iterator().next();
};

const eventDays = (event: ICAL.Event, recurring: boolean) =>
  recurring
    ? { firstDay: null, lastDay: null }
    : {
        firstDay: keyFor(event.startDate, "UTC").slice(0, 10),
        lastDay: keyFor(event.endDate, "UTC").slice(0, 10),
      };

type ImportedEvent = { uid: string; ics: string } & ReturnType<
  typeof eventDays
>;

const readCalendarPublication = (
  calendar: ICAL.Component,
  seriesLimit: number,
) => {
  if (
    calendar.hasProperty("method") &&
    textProperty(calendar, "method").toUpperCase() !== "PUBLISH"
  )
    throw new Error(
      "Export a calendar file. This file is a scheduling message.",
    );

  const groups = new Map<string, ICAL.Component[]>();
  const warnings: string[] = [];
  let invalid = 0;
  for (const member of calendar.getAllSubcomponents()) {
    if (member.name === "vtimezone") continue;
    if (member.name !== "vevent") {
      invalid++;
      warnings.push(
        `Unsupported calendar entry (${member.name.toUpperCase()}).`,
      );
      continue;
    }
    const uid = textProperty(member, "uid");
    if (!uid || uid.length > 1000) {
      invalid++;
      warnings.push(
        `${textProperty(member, "summary").slice(0, 120) || "Event"}: missing or invalid UID.`,
      );
      continue;
    }
    const group = groups.get(uid);
    if (group) group.push(member);
    else groups.set(uid, [member]);
  }
  if (groups.size > seriesLimit)
    throw new Error("Choose an export with at most 2,000 events and series.");

  const events: ImportedEvent[] = [];
  let normalizedBytes = 0;
  const encoder = new TextEncoder();
  for (const [uid, members] of groups) {
    try {
      const single = withTimeZones(newCalendar());
      const used = timeZonesUsed(members);
      for (const zone of calendar.getAllSubcomponents("vtimezone")) {
        if (used.has(textProperty(zone, "tzid")))
          single.addSubcomponent(new ICAL.Component(zone.toJSON()));
      }
      for (const member of members)
        single.addSubcomponent(new ICAL.Component(member.toJSON()));
      validateSeries(single);
      const file = serialized(single);
      normalizedBytes += encoder.encode(file).byteLength;
      if (normalizedBytes <= normalizedImportLimit) {
        const { master, recurring } = seriesFor(single);
        events.push({
          uid,
          ics: file,
          ...eventDays(new ICAL.Event(master, { exceptions: [] }), recurring),
        });
      }
    } catch (error) {
      const title = members
        .map((member) => textProperty(member, "summary"))
        .find(Boolean);
      warnings.push(
        `${title?.slice(0, 120) || "Event"}: ${error instanceof Error && error.message.length < 120 ? error.message : "could not read this event."}`,
      );
    }
  }
  if (normalizedBytes > normalizedImportLimit)
    throw new Error(
      "This calendar is too large after expanding its time zone definitions.",
    );
  const total = groups.size + invalid;
  return { events, total, warnings: warnings.slice(0, 50) };
};

export const readCalendarImport = (ics: string) =>
  readCalendarPublication(parseCalendar(ics), 2000);

const feedEventProperties = new Set([
  "uid",
  "summary",
  "description",
  "location",
  "dtstamp",
  "dtstart",
  "dtend",
  "duration",
  "status",
  "rrule",
  "rdate",
  "exdate",
  "exrule",
  "recurrence-id",
]);

const validateIcalDate = (value: string) => {
  if (!/^\d{8}(?:T\d{6}Z?)?$/u.test(value))
    throw new Error("Invalid calendar date.");
  if (value.length === 8) Temporal.PlainDate.from(value);
  else Temporal.PlainDateTime.from(value.replace(/Z$/u, ""));
};

const validateFeedSyntax = (ics: string) => {
  const stack: string[] = [];
  let components = 0;
  for (const line of ics
    .trim()
    .replace(/\r?\n[ \t]/gu, "")
    .split(/\r?\n/u)) {
    const boundary = /^(BEGIN|END):([A-Z0-9-]+)$/iu.exec(line);
    if (boundary?.[1]?.toUpperCase() === "BEGIN") {
      const name = boundary[2]!.toUpperCase();
      if (
        (stack.length === 0 && (components !== 0 || name !== "VCALENDAR")) ||
        stack.length >= 8 ||
        ++components > 4000
      )
        throw new Error("Invalid calendar structure.");
      stack.push(name);
    } else if (boundary) {
      if (stack.pop() !== boundary[2]!.toUpperCase())
        throw new Error("Invalid calendar structure.");
    } else if (!stack.length || /^(?:BEGIN|END)[;:]/iu.test(line)) {
      throw new Error("Invalid calendar structure.");
    } else if (stack.at(-1) === "VEVENT") {
      // The parser can discard trailing characters and normalize bad dates.
      const date =
        /^(DTSTART|DTEND|RECURRENCE-ID|RDATE|EXDATE)(?:;(?:[^":]|"[^"]*")*)?:(.*)$/iu.exec(
          line,
        );
      if (date)
        for (const value of date[2]!.split(",")) validateIcalDate(value);
    }
  }
  if (!components || stack.length) throw new Error("Incomplete calendar.");
};

export const readCalendarFeed = (ics: string) => {
  validateFeedSyntax(ics);
  const calendar = parseCalendar(ics);
  if (textProperty(calendar, "version") !== "2.0")
    throw new Error("Expected an iCalendar 2.0 publication.");

  const refresh = calendar.getAllProperties("refresh-interval");
  let minimumInterval = 0;
  if (refresh.length) {
    const value = refresh[0]!.getFirstValue();
    const duration = String(value);
    if (
      refresh.length > 1 ||
      !/^\+?P(?:\d+W|(?:\d+D)?(?:T(?:\d+H)?(?:\d+M)?(?:\d+S)?)?)$/u.test(
        duration,
      )
    )
      throw new Error("Invalid calendar refresh interval.");
    minimumInterval = ICAL.Duration.fromString(duration).toSeconds() * 1000;
    if (!Number.isSafeInteger(minimumInterval) || minimumInterval <= 0)
      throw new Error("Invalid calendar refresh interval.");
  }

  for (const event of calendar.getAllSubcomponents("vevent")) {
    for (const name of [
      "uid",
      "dtstart",
      "dtend",
      "duration",
      "recurrence-id",
    ]) {
      if (event.getAllProperties(name).length > 1)
        throw new Error("Duplicate calendar event property.");
    }
    for (const component of [...event.getAllSubcomponents()])
      event.removeSubcomponent(component);
    for (const property of [...event.getAllProperties()]) {
      if (!feedEventProperties.has(property.name))
        event.removeProperty(property);
      else property.removeParameter("altrep");
    }
  }
  const { events, total, warnings } = readCalendarPublication(calendar, 500);
  if (warnings.length || events.length !== total)
    throw new Error("Could not read the complete calendar publication.");
  return { events, minimumInterval };
};

export const combineCalendarEvents = (
  files: readonly string[],
  name?: string,
) => {
  const calendar = newCalendar();
  if (name) {
    const property = calendar.addPropertyWithValue("x-wr-calname", name);
    property.resetType("text");
    property.setValue(name);
  }
  const definitions = new Map<string, Map<string, string>>();
  for (const file of files) {
    const source = parseCalendar(file);
    const names = new Map<string, string>();
    for (const zone of source.getAllSubcomponents("vtimezone")) {
      const id = textProperty(zone, "tzid");
      const key = zone.toString();
      const variants = definitions.get(id) ?? new Map<string, string>();
      definitions.set(id, variants);
      const existing = variants.get(key);
      if (existing) {
        names.set(id, existing);
        continue;
      }
      const name = variants.size === 0 ? id : `Orumai/${crypto.randomUUID()}`;
      variants.set(key, name);
      names.set(id, name);
      zone.updatePropertyWithValue("tzid", name);
      calendar.addSubcomponent(zone);
    }
    for (const event of source.getAllSubcomponents("vevent")) {
      for (const property of event.getAllProperties()) {
        const id = property.getParameter("tzid");
        if (typeof id === "string") {
          const name = names.get(id);
          if (name && name !== id) property.setParameter("tzid", name);
        }
      }
      calendar.addSubcomponent(event);
    }
  }
  return serialized(calendar);
};

const editable = (component: ICAL.Component) =>
  !component.hasProperty("organizer") &&
  !component.hasProperty("attendee") &&
  !cancelled(component);

const eventFields = (event: ICAL.Event, master = event) => {
  const field = (key: string) =>
    textProperty(
      event.component.hasProperty(key) ? event.component : master.component,
      key,
    );
  return {
    title:
      textProperty(event.component, "summary") ||
      textProperty(master.component, "summary") ||
      "Untitled event",
    location: field("location"),
    description: field("description"),
  };
};

export const calendarInvitationLimit = 64 * 1024;

const invitationEventDetails = (
  item: ICAL.Event,
  startDate = item.startDate,
  endDate = item.endDate,
) => {
  const allDay = startDate.isDate;
  const zone = item.startDate.zone;
  const savedZone = textProperty(item.component, calendarTimeZoneProperty);
  const timeZone = allDay
    ? null
    : savedZone || (zone === floating ? null : zone.tzid);
  // Calendar edits store timed events in UTC with a separate display zone.
  const display = (time: ICAL.Time) => {
    const displayZone =
      savedZone || (!zone.component && time.zone !== zone ? timeZone : null);
    return displayZone && !allDay
      ? instantFor(time, displayZone)
          .toZonedDateTimeISO(displayZone)
          .toPlainDateTime()
          .toString({ smallestUnit: "second" })
      : (allDay || time.zone === zone ? time : time.convertToZone(zone))
          .toString()
          .replace(/Z$/u, "");
  };
  return {
    ...eventFields(item),
    allDay,
    start: display(startDate),
    end: display(endDate),
    timeZone,
  };
};

export const savedInvitationEvent = (ics: string) => {
  const { master, recurring } = seriesFor(withTimeZones(parseCalendar(ics)));
  if (recurring || !editable(master)) return null;
  return {
    current: invitationEventDetails(new ICAL.Event(master, { exceptions: [] })),
    reminder:
      master.hasProperty(calendarReminderPausedProperty) ||
      master
        .getAllSubcomponents("valarm")
        .some((alarm) => alarm.hasProperty(calendarReminderProperty)),
  };
};

const validateInvitationSyntax = (ics: string) => {
  const components: string[] = [];
  for (const line of ics.replace(/\r?\n[ \t]/gu, "").split(/\r?\n/u)) {
    const boundary = /^(BEGIN|END):([A-Z0-9-]+)$/iu.exec(line);
    if (boundary) {
      const name = boundary[2]!.toUpperCase();
      if (boundary[1]!.toUpperCase() === "BEGIN") components.push(name);
      else if (components.pop() !== name) throw new Error("Invalid component.");
    }
    // ICAL slices date strings at fixed positions, discarding malformed
    // separators and trailing data before the decoded date can be checked.
    if (
      components.at(-1) === "VEVENT" &&
      /^DT(?:START|END)[;:]/iu.test(line) &&
      !/^DT(?:START|END)(?:;(?:[^":]|"[^"]*")*)?:\d{8}(?:T\d{6}Z?)?$/u.test(
        line.toUpperCase(),
      )
    )
      throw new Error("Invalid event date.");
    if (components.at(-1) !== "VEVENT") continue;
    const recurrenceDates =
      /^(?:RDATE|EXDATE)(?:;(?:[^":]|"[^"]*")*)?:(.*)$/iu.exec(line);
    if (recurrenceDates)
      for (const date of recurrenceDates[1]!.split(","))
        validateIcalDate(date.toUpperCase());
    const rule = /^RRULE(?:;(?:[^":]|"[^"]*")*)?:(.*)$/iu.exec(line);
    if (rule) {
      const seen = new Set<string>();
      for (const part of rule[1]!.toUpperCase().split(";")) {
        const [name, value] = part.split("=");
        if (
          !name ||
          !value ||
          part !== `${name}=${value}` ||
          seen.has(name) ||
          !/^(?:FREQ|UNTIL|COUNT|INTERVAL|BYDAY|BYMONTHDAY|BYYEARDAY|BYWEEKNO|BYMONTH|BYSETPOS|WKST)$/u.test(
            name,
          )
        )
          throw new Error("Unsupported recurrence rule.");
        if (name === "UNTIL") validateIcalDate(value);
        if (
          /^(?:COUNT|INTERVAL)$/u.test(name) &&
          (!/^\d+$/u.test(value) ||
            !Number.isSafeInteger(Number(value)) ||
            Number(value) < 1)
        )
          throw new Error("Invalid recurrence rule.");
        seen.add(name);
      }
      if (seen.has("COUNT") && seen.has("UNTIL"))
        throw new Error("Invalid recurrence rule.");
    }
    const version = /^(SEQUENCE|DTSTAMP)(?:;(?:[^":]|"[^"]*")*)?:(.*)$/iu.exec(
      line,
    );
    if (/^(?:SEQUENCE|DTSTAMP)[;:]/iu.test(line) && !version)
      throw new Error("Invalid invitation version.");
    if (version) {
      const valid =
        version[1]!.toUpperCase() === "SEQUENCE"
          ? /^\+?\d+$/u.test(version[2]!) && Number(version[2]) <= 2_147_483_647
          : /^\d{8}T\d{6}Z$/u.test(version[2]!);
      if (!valid) throw new Error("Invalid invitation version.");
    }
  }
};

export const readCalendarMessage = (ics: string, mimeMethod?: string) => {
  validateInvitationSyntax(ics);
  const source = parseCalendar(ics);
  const method = textProperty(source, "method").toUpperCase();
  if (
    source.getAllProperties("method").length !== 1 ||
    (method !== "REQUEST" && method !== "CANCEL") ||
    (mimeMethod && mimeMethod.toUpperCase() !== method) ||
    source.getAllSubcomponents("vevent").length !== 1 ||
    source
      .getAllSubcomponents()
      .some(({ name }) => name !== "vevent" && name !== "vtimezone")
  )
    throw new Error("Expected one meeting scheduling message.");

  const { master, recurring } = seriesFor(source);
  const statuses = master.getAllProperties("status");
  if (
    master.hasProperty("exrule") ||
    (method === "CANCEL"
      ? recurring ||
        !cancelled(master) ||
        statuses.length !== 1 ||
        master.getAllSubcomponents().length !== 0
      : cancelled(master))
  )
    throw new Error("Unsupported meeting scheduling message.");
  if (
    recurring &&
    (textProperty(source, "version") !== "2.0" ||
      !master.hasProperty("summary") ||
      !master
        .getAllProperties("attendee")
        .some((attendee) => attendee.getFirstValue()) ||
      statuses.length > 1 ||
      (statuses.length === 1 &&
        !["TENTATIVE", "CONFIRMED"].includes(
          textProperty(master, "status").toUpperCase(),
        )) ||
      master
        .getAllSubcomponents()
        .some(
          (component) =>
            component.name !== "valarm" ||
            component.getAllSubcomponents().length > 0,
        ))
  )
    throw new Error("Invalid recurring meeting request.");
  const uid = textProperty(master, "uid");
  const organizerProperty = master.getFirstProperty("organizer");
  const address = textProperty(master, "organizer");
  if (
    !uid.trim() ||
    uid.length > 1000 ||
    master.getAllProperties("uid").length !== 1 ||
    !address ||
    address.length > 1000 ||
    /[\s\p{Cc}]/u.test(address) ||
    master.getAllProperties("organizer").length !== 1
  )
    throw new Error("Invalid invitation identity.");
  const uri = new URL(address);
  const organizer =
    uri.protocol === "mailto:"
      ? `mailto:${decodeURIComponent(uri.pathname).toLowerCase()}`
      : uri.href;
  if (
    uri.protocol === "mailto:" &&
    (!Schema.is(PersonEmail)(organizer.slice(7)) || uri.search || uri.hash)
  )
    throw new Error("Invalid organizer.");
  const name = organizerProperty?.getParameter("cn");
  const stamps = master.getAllProperties("dtstamp");
  const sequences = master.getAllProperties("sequence");
  const stamp = stamps[0];
  const sequence = sequences[0]?.getFirstValue() ?? 0;
  const rawStamp: unknown = stamp?.toJSON()[3];
  if (
    stamps.length > 1 ||
    sequences.length > 1 ||
    typeof sequence !== "number" ||
    (stamp &&
      (stamp.type !== "date-time" ||
        stamp.getParameter("tzid") ||
        typeof rawStamp !== "string" ||
        !rawStamp.endsWith("Z")))
  )
    throw new Error("Invalid invitation version.");
  const version =
    typeof rawStamp === "string"
      ? {
          sequence,
          dtstamp: calendarInstant(rawStamp.slice(0, -1), "UTC").toString(),
        }
      : null;
  if (recurring && !version) throw new Error("Missing invitation version.");

  const identity = { organizer, uid };
  const organizerDetails = {
    organizer: uri.protocol === "mailto:" ? organizer.slice(7) : organizer,
    organizerName: typeof name === "string" ? name.slice(0, 250) : "",
  };

  const calendar = withTimeZones(newCalendar());
  const event = new ICAL.Component("vevent");
  calendar.addSubcomponent(event);
  // Copy event details and times. The saved copy is editable and carries
  // neither scheduling properties nor alarms from the incoming message.
  for (const key of [
    "summary",
    "location",
    "description",
    "dtstart",
    "dtend",
    "duration",
  ]) {
    const properties = master.getAllProperties(key);
    if (properties.length > 1) throw new Error("Duplicate event property.");
    const property = properties[0];
    if (!property) continue;
    if (key === "dtstart" || key === "dtend") {
      const value: unknown = property.toJSON()[3];
      if (typeof value !== "string") throw new Error("Invalid event date.");
      if (property.type === "date") calendarDate(value);
      else if (property.type === "date-time")
        calendarInstant(value.replace(/Z$/u, ""), "UTC");
      else throw new Error("Invalid event date.");
    }
    event.addProperty(new ICAL.Property(property.toJSON()));
  }
  if (event.hasProperty("duration") && event.hasProperty("dtend"))
    throw new Error("Invalid event duration.");
  for (const key of recurringProperties)
    for (const property of master.getAllProperties(key))
      event.addProperty(new ICAL.Property(property.toJSON()));
  const used = timeZonesUsed([event]);
  for (const zone of source.getAllSubcomponents("vtimezone")) {
    if (used.has(textProperty(zone, "tzid")))
      calendar.addSubcomponent(new ICAL.Component(zone.toJSON()));
  }
  if (method === "CANCEL") {
    if (!version || sequences.length !== 1)
      throw new Error("Missing cancellation version.");
    if (event.hasProperty("dtstart")) validateSeries(calendar);
    return {
      method: "CANCEL" as const,
      identity,
      version,
      details: organizerDetails,
    };
  }

  validateSeries(calendar);
  const item = new ICAL.Event(event, { exceptions: [] });
  for (const key of ["rdate", "exdate"]) {
    for (const property of event.getAllProperties(key)) {
      for (const date of property.getValues() as ICAL.Time[]) {
        if (
          date.isDate !== item.startDate.isDate ||
          (!date.isDate &&
            (date.zone === floating) !== (item.startDate.zone === floating))
        )
          throw new Error("Recurrence dates do not match the event start.");
      }
    }
  }
  const first = recurring ? firstOccurrenceStart(item) : item.startDate;
  if (!first) throw new Error("The invitation has no occurrences.");
  const details = recurring
    ? invitationEventDetails(
        item,
        first,
        ICAL.Time.fromString(recurrenceEnd(item, "UTC")(first), null),
      )
    : invitationEventDetails(item);
  const { title, location, description, allDay, start, end } = details;
  if (title.length > 250 || location.length > 500 || description.length > 8000)
    throw new Error("Event details are too long.");
  if (allDay) {
    calendarDate(start);
    calendarDate(end);
  } else {
    calendarInstant(start, "UTC");
    calendarInstant(end, "UTC");
  }
  return {
    method: "REQUEST" as const,
    identity,
    version,
    recurring,
    details: {
      ...details,
      ...organizerDetails,
      ...(recurring ? { recurring: true as const } : {}),
    },
    localCopy: (id: string, reminder = false, floatingZone = "UTC") => {
      event.updatePropertyWithValue("uid", `${id}@oneapp`);
      event.updatePropertyWithValue("dtstamp", utcTime(Temporal.Now.instant()));
      const reminderEndsAt =
        reminder && !recurring && !allDay
          ? instantFor(item.startDate, floatingZone).epochMilliseconds
          : null;
      const reminderTimes = setCalendarReminder(item, reminderEndsAt);
      event.removeProperty(calendarReminderPausedProperty);
      if (reminder && !recurring && allDay)
        event.addPropertyWithValue(calendarReminderPausedProperty, "TRUE");
      return {
        ics: serialized(calendar),
        ...eventDays(item, recurring),
        ...reminderTimes,
      };
    },
  };
};

export const readCalendarInvitation = (ics: string) => {
  const message = readCalendarMessage(ics, "REQUEST");
  if (message.method !== "REQUEST")
    throw new Error("Expected a meeting request.");
  return message;
};

export const calendarEventStartDay = (
  ics: string,
  timeZone: string,
  occurrence?: string,
) => {
  const { master, exceptions, recurring } = seriesFor(
    withTimeZones(parseCalendar(ics)),
  );
  if (cancelled(master)) return null;
  const event = new ICAL.Event(master, { exceptions: [] });
  const start =
    occurrence === undefined
      ? recurring
        ? firstOccurrenceStart(event, exceptions, timeZone)
        : event.startDate
      : recurring
        ? occurrenceStart(event, exceptions, occurrence)
        : null;
  if (!start) return null;
  return start.isDate
    ? start.toString()
    : instantFor(start, timeZone)
        .toZonedDateTimeISO(timeZone)
        .toPlainDate()
        .toString();
};

const repeatFor = (event: ICAL.Event): CalendarRepeat | null => {
  const rule = event.component.getFirstPropertyValue("rrule");
  const start = event.startDate;
  if (
    !(rule instanceof ICAL.Recur) ||
    rule.interval !== 1 ||
    rule.count ||
    event.component.hasProperty("rdate") ||
    (!start.isDate && start.zone === floating)
  )
    return null;
  const frequency = rule.freq?.toLowerCase();
  if (
    frequency !== "daily" &&
    frequency !== "weekly" &&
    frequency !== "monthly"
  )
    return null;
  const parts = Object.keys(rule.parts);
  if (parts.length) {
    const weekdays = rule.getComponent("BYDAY");
    if (
      frequency !== "weekly" ||
      parts.length !== 1 ||
      weekdays.length !== 1 ||
      weekdays[0] !== ICAL.Recur.numericDayToIcalDay(start.dayOfWeek())
    )
      return null;
  }
  let zone = "UTC";
  if (!start.isDate) {
    try {
      zone = calendarTimeZone(start.zone.tzid);
    } catch {
      return null;
    }
  }
  const until = rule.until?.isDate
    ? rule.until.toString()
    : rule.until
      ? instantFor(rule.until, zone)
          .toZonedDateTimeISO(zone)
          .toPlainDate()
          .toString()
      : null;
  return { frequency, until };
};

const utcTime = (instant: Temporal.Instant) =>
  ICAL.Time.fromJSDate(new Date(instant.epochMilliseconds), true);

const localTime = (
  instant: Temporal.Instant,
  zone: string,
  calendar: ICAL.Component,
) => {
  if (zone === "UTC") return utcTime(instant);
  const local = instant.toZonedDateTimeISO(zone).toPlainDateTime();
  const time = ICAL.Time.fromDateTimeString(
    local.toString({ smallestUnit: "second" }),
  );
  time.zone = calendar.getTimeZoneByID(zone);
  return time;
};

const recurrenceRule = (
  repeat: CalendarRepeat,
  start: ICAL.Time,
  zone: string,
) => {
  const until = repeat.until === null ? null : calendarDate(repeat.until);
  if (until && until.toString() < start.toString().slice(0, 10))
    throw new RangeError(
      "The last day to repeat must be on or after the first day.",
    );
  return ICAL.Recur.fromData({
    freq: repeat.frequency.toUpperCase(),
    ...(until
      ? {
          until: start.isDate
            ? ICAL.Time.fromDateString(until.toString())
            : utcTime(
                until
                  .add({ days: 1 })
                  .toZonedDateTime(zone)
                  .toInstant()
                  .subtract({ seconds: 1 }),
              ),
        }
      : {}),
  });
};

// Simple timed rules can start iterating near the requested date. Keep the
// original weekday or month day and let ical.js apply the rule and UNTIL.
const recurrenceIterator = (event: ICAL.Event, after: number) => {
  const start = event.startDate;
  const repeat = !start.isDate && repeatFor(event);
  if (!repeat || !Number.isFinite(after)) return event.iterator();
  const first = calendarDate(start.toString().slice(0, 10));
  const near = Temporal.Instant.fromEpochMilliseconds(after)
    .toZonedDateTimeISO(start.zone.tzid)
    .toPlainDate()
    .subtract({ days: 1 });
  if (Temporal.PlainDate.compare(first, near) >= 0) return event.iterator();

  const days = first.until(near).days;
  let anchor = near;
  if (repeat.frequency === "weekly")
    anchor = first.add({ days: days - (days % 7) });
  if (repeat.frequency === "monthly") {
    anchor = near.with({ day: 1 }).subtract({ months: 1 });
    while (anchor.daysInMonth < first.day)
      anchor = anchor.subtract({ months: 1 });
    anchor = anchor.with({ day: first.day });
    if (Temporal.PlainDate.compare(anchor, first) <= 0) return event.iterator();
  }
  const time = start.clone();
  time.year = anchor.year;
  time.month = anchor.month;
  time.day = anchor.day;
  return event.iterator(time);
};

const findOccurrence = (event: ICAL.Event, key: string) => {
  if (recurrenceExclusions(event).some((value) => occurrenceKey(value) === key))
    return null;
  if (occurrenceKey(event.startDate) === key) return event.startDate;
  const iterator = recurrenceIterator(event, Date.parse(key));
  for (let count = 0; count < recurrenceExpansionLimit; count++) {
    const time = iterator.next();
    if (!time) break;
    const candidate = occurrenceKey(time);
    if (candidate === key) return time;
    if (candidate > key) break;
  }
  return null;
};

const recurrenceOverrides = (exceptions: readonly ICAL.Component[]) =>
  new Map(
    exceptions.map((component) => {
      const item = new ICAL.Event(component, { exceptions: [] });
      return [occurrenceKey(item.recurrenceId), item];
    }),
  );

const firstOccurrenceStart = (
  event: ICAL.Event,
  exceptions: readonly ICAL.Component[] = [],
  timeZone = "UTC",
) => {
  const overrides = recurrenceOverrides(exceptions);
  const excluded = new Set(recurrenceExclusions(event).map(occurrenceKey));
  for (const key of overrides.keys()) excluded.add(key);
  let first = excluded.has(occurrenceKey(event.startDate))
    ? null
    : event.startDate;
  const earlier = (time: ICAL.Time) =>
    !first || keyFor(time, timeZone) < keyFor(first, timeZone);
  for (const item of overrides.values())
    if (!cancelled(item.component) && earlier(item.startDate))
      first = item.startDate;
  const iterator = event.iterator();
  for (let count = 0; count < recurrenceExpansionLimit; count++) {
    const time = iterator.next();
    if (!time) break;
    if (excluded.has(occurrenceKey(time))) continue;
    if (earlier(time)) first = time;
    break;
  }
  return first;
};

const occurrenceStart = (
  event: ICAL.Event,
  exceptions: readonly ICAL.Component[],
  key: string,
) => {
  const item = recurrenceOverrides(exceptions).get(key);
  return item
    ? cancelled(item.component)
      ? null
      : item.startDate
    : findOccurrence(event, key);
};

export const currentSeriesReminderStart = (ics: string, occurrence: string) => {
  const { master, exceptions } = seriesFor(withTimeZones(parseCalendar(ics)));
  const event = new ICAL.Event(master, { exceptions: [] });
  if (cancelled(master) || event.startDate.isDate || !repeatFor(event))
    return null;
  const start = occurrenceStart(event, exceptions, occurrence);
  return start && !start.isDate
    ? instantFor(start, "UTC").epochMilliseconds
    : null;
};

export const calendarSeriesReminderWindow = (
  ics: string,
  after: number,
  through = after,
) => {
  const { master, exceptions } = seriesFor(withTimeZones(parseCalendar(ics)));
  const event = new ICAL.Event(master, { exceptions: [] });
  const due: { occurrence: string; start: number }[] = [];
  let next: number | null = null;
  if (cancelled(master) || event.startDate.isDate || !repeatFor(event))
    return { due, next };
  const track = (time: ICAL.Time, occurrence: string) => {
    if (time.isDate) return false;
    const start = instantFor(time, "UTC").epochMilliseconds;
    if (start <= after) return false;
    if (start <= through) {
      due.push({ occurrence, start });
      return false;
    }
    if (next === null || start < next) next = start;
    return true;
  };
  const overrides = recurrenceOverrides(exceptions);
  for (const [key, item] of overrides)
    if (!cancelled(item.component)) track(item.startDate, key);
  const excluded = new Set(recurrenceExclusions(event).map(occurrenceKey));
  const iterator = recurrenceIterator(event, after);
  for (let count = 0; count < recurrenceExpansionLimit; count++) {
    const time = iterator.next();
    if (!time) break;
    const key = occurrenceKey(time);
    if (!overrides.has(key) && !excluded.has(key) && track(time, key)) break;
  }
  return { due, next };
};

const recurrenceEnd = (event: ICAL.Event, timeZone: string) => {
  if (!event.startDate.isDate && event.component.hasProperty("dtend")) {
    const milliseconds =
      instantFor(event.endDate, timeZone).epochMilliseconds -
      instantFor(event.startDate, timeZone).epochMilliseconds;
    return (time: ICAL.Time) =>
      instantFor(time, timeZone).add({ milliseconds }).toString();
  }
  const duration = event.duration;
  return (time: ICAL.Time) => {
    const end = time.clone();
    end.addDuration(duration);
    return keyFor(end, timeZone);
  };
};

// Keep individual changes attached to their original calendar dates when
// the rule or time changes. Reject a schedule that would orphan them.
const keepRecurrenceExceptions = (
  master: ICAL.Event,
  originalStart: ICAL.Time,
  overrides: readonly ICAL.Event[],
  exclusions: readonly ICAL.Time[],
) => {
  if (!overrides.length && !exclusions.length) return;
  if (!master.isRecurring())
    throw new RangeError(
      "This series has individual changes. Keep it repeating to preserve them.",
    );
  const originalDate = (time: ICAL.Time) =>
    time.isDate || time.zone === originalStart.zone
      ? time.toString().slice(0, 10)
      : instantFor(time, originalStart.zone.tzid)
          .toZonedDateTimeISO(originalStart.zone.tzid)
          .toPlainDate()
          .toString();
  const dates = new Set([
    ...overrides.map((item) => originalDate(item.recurrenceId)),
    ...exclusions.map(originalDate),
  ]);
  const last = Array.from(dates).sort().at(-1)!;
  const slots = new Map<string, ICAL.Time>();
  const track = (time: ICAL.Time) => {
    const day = time.toString().slice(0, 10);
    if (dates.has(day)) slots.set(day, time.clone());
    return day;
  };
  track(master.startDate);
  const iterator = master.iterator();
  for (
    let count = 0;
    count < recurrenceExpansionLimit && slots.size < dates.size;
    count++
  ) {
    const time = iterator.next();
    if (!time || track(time) > last) break;
  }
  if (slots.size !== dates.size)
    throw new RangeError(
      "This schedule would remove individually changed occurrences. Keep those dates in the series.",
    );
  for (const item of overrides)
    item.recurrenceId = slots.get(originalDate(item.recurrenceId))!;
  for (const time of exclusions) {
    const replacement = slots.get(originalDate(time))!;
    const property = master.component.addPropertyWithValue(
      "exdate",
      replacement,
    );
    if (
      !replacement.isDate &&
      replacement.zone !== utc &&
      replacement.zone !== floating
    )
      property.setParameter("tzid", replacement.zone.tzid);
  }
};

type RecurrenceWrite = {
  repeat?: CalendarRepeat | null;
  occurrence?: string;
  seriesReminder?: boolean;
};

const setCalendarReminder = (
  event: ICAL.Event,
  reminderEndsAt: number | null,
) => {
  for (const alarm of event.component.getAllSubcomponents("valarm"))
    if (alarm.hasProperty(calendarReminderProperty))
      event.component.removeSubcomponent(alarm);
  if (reminderEndsAt !== null) {
    const alarm = new ICAL.Component("valarm");
    alarm.addPropertyWithValue("action", "DISPLAY");
    alarm.addPropertyWithValue("description", event.summary);
    alarm.addPropertyWithValue(
      "trigger",
      ICAL.Duration.fromString(`-PT${calendarReminderMinutes}M`),
    );
    alarm.addPropertyWithValue(calendarReminderProperty, "TRUE");
    event.component.addSubcomponent(alarm);
  }
  return {
    remindAt:
      reminderEndsAt === null
        ? null
        : reminderEndsAt - calendarReminderMinutes * 60_000,
    reminderEndsAt,
  };
};

export const writeCalendarEvent = (
  draft: CalendarDraft,
  uid: string,
  previous?: string,
  options: RecurrenceWrite = {},
) => {
  const calendar = withTimeZones(
    previous ? parseCalendar(previous) : newCalendar(),
  );
  const series = previous ? seriesFor(calendar) : undefined;
  if (series && !editable(series.master)) return null;
  const master = new ICAL.Event(series?.master, { exceptions: [] });
  const { repeat, occurrence } = options;
  let event = master;
  let originalSlot: ICAL.Time | null = null;
  if (occurrence !== undefined) {
    if (!series?.recurring || repeat) return null;
    const override = series.exceptions.find((component) => {
      const id = component.getFirstPropertyValue("recurrence-id");
      return id instanceof ICAL.Time && occurrenceKey(id) === occurrence;
    });
    if (override && !editable(override)) return null;
    event = new ICAL.Event(override, { exceptions: [] });
    originalSlot = override
      ? event.recurrenceId
      : findOccurrence(master, occurrence);
    if (!originalSlot)
      throw new RangeError("This occurrence is no longer in the series.");
    if (!override) {
      calendar.addSubcomponent(event.component);
      event.recurrenceId = originalSlot;
    }
  } else if (
    series?.recurring &&
    (repeat === undefined || !repeatFor(master))
  ) {
    return null;
  }

  const previousStart = event.startDate;
  let before: Parameters<typeof calendarDraftTimes>[1];
  if (!draft.allDay && previousStart && !previousStart.isDate) {
    before = {
      start: instantFor(previousStart, draft.timeZone),
      end: instantFor(event.endDate, draft.timeZone),
    };
  } else if (
    !draft.allDay &&
    !previousStart &&
    originalSlot &&
    !originalSlot.isDate
  ) {
    const end = recurrenceEnd(master, draft.timeZone);
    before = {
      start: instantFor(originalSlot, draft.timeZone),
      end: Temporal.Instant.from(end(originalSlot)),
    };
  }
  const times = calendarDraftTimes(draft, before);
  const previousRepeat =
    previous && event === master && series?.recurring
      ? repeatFor(master)
      : null;
  const overrides =
    event === master
      ? (series?.exceptions ?? []).map((component) => new ICAL.Event(component))
      : [];
  const exclusions = event === master ? recurrenceExclusions(event) : [];
  if (!series) calendar.addSubcomponent(event.component);

  event.uid = uid;
  const base = event !== master ? eventFields(master) : null;
  const fields = {
    summary: [draft.title.trim(), base?.title],
    location: [draft.location.trim(), base?.location],
    description: [draft.description, base?.description],
  } as const;
  for (const [key, [value, inherited]] of Object.entries(fields)) {
    if (value === inherited) event.component.removeProperty(key);
    else event.component.updatePropertyWithValue(key, value);
  }
  event.component.updatePropertyWithValue(
    "dtstamp",
    ICAL.Time.fromJSDate(new Date(), true),
  );
  event.component.removeProperty(calendarTimeZoneProperty);
  if (times) event.component.removeProperty(calendarReminderPausedProperty);

  if (!times) {
    event.startDate = ICAL.Time.fromDateString(draft.start);
    event.endDate = ICAL.Time.fromDateString(draft.end);
  } else {
    // A series repeats at its local wall time, including after a clock change.
    event.startDate = repeat
      ? localTime(times.start, times.zone, calendar)
      : utcTime(times.start);
    event.endDate = repeat
      ? localTime(times.end, times.zone, calendar)
      : utcTime(times.end);
    event.component.addPropertyWithValue(calendarTimeZoneProperty, times.zone);
  }

  if (event === master) {
    const sameStart =
      previousStart &&
      occurrenceKey(previousStart) === occurrenceKey(event.startDate) &&
      previousStart.zone.tzid === event.startDate.zone.tzid;
    const sameRepeat =
      previousRepeat &&
      repeat &&
      previousRepeat.frequency === repeat.frequency &&
      previousRepeat.until === repeat.until;
    if (!(sameStart && sameRepeat)) {
      event.component.removeProperty("rrule");
      if (repeat)
        event.component.addPropertyWithValue(
          "rrule",
          recurrenceRule(repeat, event.startDate, times?.zone ?? "UTC"),
        );
      if (previousStart) {
        event.component.removeAllProperties("exdate");
        keepRecurrenceExceptions(event, previousStart, overrides, exclusions);
      }
    }
  }
  const recurring = Boolean(repeat || originalSlot);
  const seriesReminder = originalSlot
    ? options.seriesReminder === true
    : Boolean(times && repeat && draft.reminder);
  const reminderEndsAt =
    times && draft.reminder && event === master
      ? times.start.epochMilliseconds
      : null;
  const reminderTimes = setCalendarReminder(event, reminderEndsAt);
  return {
    ics: serialized(calendar),
    ...eventDays(master, recurring),
    remindAt: recurring ? null : reminderTimes.remindAt,
    reminderEndsAt: recurring ? null : reminderTimes.reminderEndsAt,
    seriesReminder,
  };
};

export const deleteCalendarEvent = (ics: string, occurrence?: string) => {
  const calendar = withTimeZones(parseCalendar(ics));
  const { master, exceptions, recurring } = seriesFor(calendar);
  const event = new ICAL.Event(master, { exceptions: [] });
  if (!editable(master) || (recurring && !repeatFor(event))) return null;
  if (occurrence === undefined) return { ics: null };
  if (!recurring) return null;
  const override = recurrenceOverrides(exceptions).get(occurrence);
  if (override && !editable(override.component)) return null;
  const slot = override?.recurrenceId ?? findOccurrence(event, occurrence);
  if (!slot) return null;
  if (override) calendar.removeSubcomponent(override.component);
  if (
    !recurrenceExclusions(event).some(
      (time) => occurrenceKey(time) === occurrence,
    )
  ) {
    const property = master.addPropertyWithValue("exdate", slot);
    if (!slot.isDate && slot.zone !== utc && slot.zone !== floating)
      property.setParameter("tzid", slot.zone.tzid);
  }
  return { ics: serialized(calendar) };
};

export type CalendarEventRow = {
  id: string;
  calendar_id: string;
  revision: string;
  ics: string;
  remind_at: number | null;
  series_reminder?: number;
  read_only?: number;
};

export const calendarRange = (
  start: string,
  timeZone: string,
  end = calendarDays(start, 7),
) => ({
  start,
  end,
  timeZone,
  from: calendarDate(start).toZonedDateTime(timeZone).toInstant().toString(),
  to: calendarDate(end).toZonedDateTime(timeZone).toInstant().toString(),
});

type CalendarRange = ReturnType<typeof calendarRange>;

const draftFor = (
  event: ICAL.Event,
  fields: ReturnType<typeof eventFields>,
  start: string,
  end: string,
  timeZone: string,
  reminder: boolean,
): CalendarDraft | null => {
  const date = event.startDate;
  let zone = "";
  if (!date.isDate) {
    try {
      zone = calendarTimeZone(
        textProperty(event.component, calendarTimeZoneProperty) ||
          (date.zone === floating ? timeZone : date.zone.tzid),
      );
    } catch {
      zone = "UTC";
    }
  }
  const toInput = (value: string) =>
    date.isDate
      ? value
      : Temporal.Instant.from(value)
          .toZonedDateTimeISO(zone)
          .toPlainDateTime()
          .toString({ smallestUnit: "second" });
  if (
    fields.title.length > 250 ||
    fields.location.length > 500 ||
    fields.description.length > 8000
  )
    return null;
  return {
    ...fields,
    allDay: date.isDate,
    start: toInput(start),
    end: toInput(end),
    timeZone: zone,
    reminder,
  };
};

export const calendarOccurrences = (
  row: CalendarEventRow,
  range: CalendarRange,
) => {
  const { timeZone } = range;
  const { master, exceptions, recurring } = seriesFor(
    withTimeZones(parseCalendar(row.ics)),
  );
  const events: CalendarOccurrence[] = [];
  if (cancelled(master)) return { events, incomplete: false };

  const intersects = (start: string, end: string, allDay: boolean) => {
    const from = allDay ? range.start : range.from;
    const to = allDay ? range.end : range.to;
    return start < to && (end > from || (start === end && start >= from));
  };
  const event = new ICAL.Event(master, { exceptions: [] });
  const canEdit = !row.read_only && editable(master);
  const repeat = recurring && canEdit ? repeatFor(event) : null;
  const seriesDraft = repeat
    ? draftFor(
        event,
        eventFields(event),
        keyFor(event.startDate, timeZone),
        keyFor(event.endDate, timeZone),
        timeZone,
        !event.startDate.isDate && row.series_reminder === 1,
      )
    : null;
  const add = (
    item: ICAL.Event,
    start: string,
    end: string,
    occurrence: string,
  ) => {
    const allDay = item.startDate.isDate;
    if (!intersects(start, end, allDay)) return;
    const fields = eventFields(item, event);
    events.push({
      id: row.id,
      calendarId: row.calendar_id,
      occurrence,
      ...fields,
      allDay,
      start,
      end,
      recurring,
      draft:
        canEdit && editable(item.component)
          ? draftFor(
              item,
              fields,
              start,
              end,
              timeZone,
              !allDay &&
                (recurring
                  ? row.series_reminder === 1
                  : row.remind_at !== null),
            )
          : null,
      ...(repeat && seriesDraft && editable(item.component)
        ? { series: { draft: seriesDraft, repeat } }
        : {}),
      revision: row.revision,
    });
  };
  const addItem = (item: ICAL.Event, occurrence: string) =>
    add(
      item,
      keyFor(item.startDate, timeZone),
      keyFor(item.endDate, timeZone),
      occurrence,
    );
  if (!recurring) {
    addItem(event, keyFor(event.startDate, timeZone));
    return { events, incomplete: false };
  }

  const overrides = recurrenceOverrides(exceptions);
  for (const [key, item] of overrides)
    if (!cancelled(item.component)) addItem(item, key);

  const allDay = event.startDate.isDate;
  const endOf = recurrenceEnd(event, timeZone);
  const duration = allDay
    ? 0
    : Date.parse(endOf(event.startDate)) -
      instantFor(event.startDate, timeZone).epochMilliseconds;
  const iterator = recurrenceIterator(event, Date.parse(range.from) - duration);
  const seen = new Set(overrides.keys());
  for (const date of recurrenceExclusions(event)) seen.add(occurrenceKey(date));

  // DTSTART belongs to the recurrence set even in a series built from RDATE.
  const first = occurrenceKey(event.startDate);
  if (!seen.has(first)) addItem(event, first);
  seen.add(first);

  for (let count = 0; count < recurrenceExpansionLimit; count++) {
    const time = iterator.next();
    if (!time) return { events, incomplete: false };
    const start = keyFor(time, timeZone);
    if (start >= (allDay ? range.end : range.to))
      return { events, incomplete: false };
    const key = time.zone === floating ? time.toString() : start;
    if (seen.has(key)) continue;
    seen.add(key);
    add(event, start, endOf(time), key);
  }
  return { events, incomplete: true };
};

// Rank the series by an actual occurrence at the checkpoint, including moved
// instances whose recurrence ID is outside the upcoming window.
export const calendarReplicaPriority = (
  ics: string,
  at: number,
  timeZone: string,
): { phase: 0 | 1; time: number } => {
  const { master, exceptions, recurring } = seriesFor(
    withTimeZones(parseCalendar(ics)),
  );
  const event = new ICAL.Event(master, { exceptions: [] });
  if (cancelled(master)) return { phase: 1, time: 0 };
  const millis = (date: ICAL.Time) =>
    date.isDate
      ? calendarDate(date.toString()).toZonedDateTime(timeZone)
          .epochMilliseconds
      : instantFor(date, timeZone).epochMilliseconds;
  const endMillis = (end: string) =>
    end.length === 10
      ? calendarDate(end).toZonedDateTime(timeZone).epochMilliseconds
      : Date.parse(end);
  let upcoming = Infinity;
  let latest = -Infinity;
  const track = (start: ICAL.Time, end: number) => {
    const time = millis(start);
    if (time >= at || end > at)
      upcoming = Math.min(upcoming, Math.max(at, time));
    else latest = Math.max(latest, time);
    return time >= at;
  };
  if (!recurring) {
    track(event.startDate, millis(event.endDate));
  } else {
    const overrides = recurrenceOverrides(exceptions);
    for (const item of overrides.values())
      if (!cancelled(item.component))
        track(item.startDate, millis(item.endDate));
    const excluded = new Set(recurrenceExclusions(event).map(occurrenceKey));
    const endOf = recurrenceEnd(event, timeZone);
    const include = (time: ICAL.Time) => {
      const key = occurrenceKey(time);
      return !overrides.has(key) && !excluded.has(key);
    };
    const first = event.startDate;
    if (include(first)) track(first, endMillis(endOf(first)));
    const duration = millis(event.endDate) - millis(first);
    const until = event.component.getFirstPropertyValue("rrule");
    const anchor =
      until instanceof ICAL.Recur && until.until
        ? Math.min(at, millis(until.until))
        : at;
    const iterate = (iterator: ReturnType<ICAL.Event["iterator"]>) => {
      let found = false;
      for (let count = 0; count < recurrenceExpansionLimit; count++) {
        const time = iterator.next();
        if (!time) break;
        if (!include(time)) continue;
        found = true;
        if (track(time, endMillis(endOf(time)))) break;
      }
      return found;
    };
    if (!iterate(recurrenceIterator(event, anchor - duration)))
      iterate(event.iterator());
  }
  return upcoming < Infinity
    ? { phase: 0, time: upcoming }
    : { phase: 1, time: latest > -Infinity ? -latest : 0 };
};
