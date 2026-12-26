// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8520 — GetTemporalRelativeToOption.
import { ZONED_DATE_TIME_FIELDS, interpretTemporalDateTimeFields, prepareCalendarFields } from "./calendar-fields.js";
import { getTemporalCalendarIdentifierWithISODefault, toAnnotatedCalendar } from "./calendar-id.js";
import { type PropertyBag, isObject } from "../shared/get-option.js";
import { getSlots, typeError } from "../shared/intrinsics.js";
import { type ISODate, requireISODateWithinLimits } from "./iso-calendar.js";
import { getDateTimeSlots } from "./iso-date-time.js";
import { parseTemporalDateTimeString } from "./iso-parse.js";
import { type PlainDateSlots, type ZonedDateTimeSlots, zonedDateTimeSlots } from "./slots.js";
import { type OffsetRules, interpretISODateTimeOffset, toTemporalTimeZoneIdentifier } from "./time-zone.js";
import { interpretParsedOffset } from "./to-temporal-zoned-date-time.js";

/** The start of a duration: a date, or a zoned date-time. */
export type RelativeTo =
  | { readonly plain: PlainDateSlots; readonly zoned: undefined }
  | { readonly plain: undefined; readonly zoned: ZonedDateTimeSlots };

const RELATIVE_TO_RULES: OffsetRules = { disambiguation: "compatible", offsetOption: "reject" };

function plainRelativeTo(isoDate: ISODate, calendar: string): RelativeTo {
  return { plain: { isoDate, calendar }, zoned: undefined };
}

/** The start in a property bag or in an object of a Temporal type. */
function toRelativeTo(value: PropertyBag): RelativeTo {
  const zoned = getSlots(zonedDateTimeSlots, value);
  if (zoned !== undefined) return { plain: undefined, zoned };
  const slots = getDateTimeSlots(value);
  if (slots !== undefined) return plainRelativeTo(slots.isoDate, slots.calendar);
  const calendar = getTemporalCalendarIdentifierWithISODefault(value);
  const fields = prepareCalendarFields(calendar, value, ZONED_DATE_TIME_FIELDS);
  const { isoDate, time } = interpretTemporalDateTimeFields(calendar, fields, "constrain");
  const { offset, timeZone } = fields;
  if (timeZone === undefined) return plainRelativeTo(isoDate, calendar);
  const clock = { time, offsetNanoseconds: offset, isToTheMinute: false };
  const epochNanoseconds = interpretISODateTimeOffset(isoDate, clock, timeZone, RELATIVE_TO_RULES);
  return { plain: undefined, zoned: { epochNanoseconds, timeZone, calendar } };
}

/** GetTemporalRelativeToOption, or undefined where the option is absent. */
export function getTemporalRelativeToOption(options: PropertyBag): RelativeTo | undefined {
  const value = options.relativeTo;
  if (value === undefined) return undefined;
  if (isObject(value)) return toRelativeTo(value);
  if (typeof value !== "string") throw typeError("relativeTo must be an object or a string");
  const parsed = parseTemporalDateTimeString(value, true);
  const { date, annotations } = parsed;
  if (annotations.timeZone === "") {
    return plainRelativeTo(requireISODateWithinLimits(date), toAnnotatedCalendar(annotations.calendar));
  }
  const timeZone = toTemporalTimeZoneIdentifier(annotations.timeZone);
  const calendar = toAnnotatedCalendar(annotations.calendar);
  const epochNanoseconds = interpretParsedOffset(parsed, timeZone, RELATIVE_TO_RULES);
  return { plain: undefined, zoned: { epochNanoseconds, timeZone, calendar } };
}
