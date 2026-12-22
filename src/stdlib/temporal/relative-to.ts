// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8520 — GetTemporalRelativeToOption. A time zone is recognised and refused: that form comes with ZonedDateTime.
import { type PropertyBag, isObject } from "./abstract-ops.js";
import { ZONED_DATE_TIME_FIELDS, interpretTemporalDateTimeFields, prepareCalendarFields } from "./calendar-fields.js";
import { getTemporalCalendarIdentifierWithISODefault, toAnnotatedCalendar } from "./calendar-id.js";
import { requireISODateWithinLimits } from "./iso-calendar.js";
import { parseTemporalDateTimeString } from "./iso-parse.js";
import { type PlainDateSlots, plainDateSlots, plainDateTimeSlots, zonedDateTimeSlots } from "./slots.js";
import { toTemporalTimeZoneIdentifier } from "./time-zone.js";

/** The Error is of no type that a caller expects. */
function rejectTimeZone(): never {
  throw new Error("relativeTo with a time zone is not implemented");
}

/** The date in a property bag or in an object of a Temporal type. */
function toRelativeDate(value: PropertyBag): PlainDateSlots {
  if (zonedDateTimeSlots.has(value)) rejectTimeZone();
  const slots = plainDateSlots.get(value) || plainDateTimeSlots.get(value);
  if (slots !== undefined) return { isoDate: slots.isoDate, calendar: slots.calendar };
  const calendar = getTemporalCalendarIdentifierWithISODefault(value);
  const fields = prepareCalendarFields(value, ZONED_DATE_TIME_FIELDS);
  const { isoDate } = interpretTemporalDateTimeFields(calendar, fields, "constrain");
  if (fields.timeZone !== undefined) rejectTimeZone();
  return { isoDate, calendar };
}

/** GetTemporalRelativeToOption: the date, or undefined where the option is absent. */
export function getTemporalRelativeToOption(options: PropertyBag): PlainDateSlots | undefined {
  const value = options.relativeTo;
  if (value === undefined) return undefined;
  if (isObject(value)) return toRelativeDate(value);
  if (typeof value !== "string") throw new TypeError("relativeTo must be an object or a string");
  const { date, annotations } = parseTemporalDateTimeString(value, true);
  if (annotations.timeZone !== "") {
    toTemporalTimeZoneIdentifier(annotations.timeZone);
    rejectTimeZone();
  }
  return { isoDate: requireISODateWithinLimits(date), calendar: toAnnotatedCalendar(annotations.calendar) };
}
