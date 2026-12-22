// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8520 — PrepareCalendarFields and what it feeds: the fields of a date in a property bag, and the date that they name.
// The fields are read in alphabetical order, which a program can observe.
import {
  type PropertyBag,
  readField,
  toIntegerWithTruncation,
  toPositiveIntegerWithTruncation,
  toPrimitive,
  valueOr,
} from "./abstract-ops.js";
import { requireISOCalendar } from "./calendar-id.js";
import { type ISODate, regulateISODate, requireISODateWithinLimits } from "./iso-calendar.js";
import { parseDateTimeUTCOffset } from "./iso-time-parse.js";
import type { Overflow } from "./options.js";
import { isDigitCode } from "./text-cursor.js";
import { toTemporalTimeZoneIdentifier } from "./time-zone.js";

/** A Calendar Fields Record for a date. */
export interface DateFields {
  readonly day: number | undefined;
  readonly month: number | undefined;
  readonly monthCode: string | undefined;
  readonly year: number | undefined;
}

/** ToPrimitive with hint string, and the TypeError for any other type. */
function requireString(value: unknown, name: string): string {
  const text = toPrimitive(value, "string");
  if (typeof text !== "string") throw new TypeError(`${name} must be a string`);
  return text;
}

/** ToMonthCode, or undefined where the field is absent. A code is "M", two digits and, for a leap month, "L". */
function readMonthCode(bag: PropertyBag): string | undefined {
  const value = bag.monthCode;
  if (value === undefined) return undefined;
  const code = requireString(value, "monthCode");
  const isLeap = code.length === 4 && code.endsWith("L");
  const hasDigits = isDigitCode(code.charCodeAt(1)) && isDigitCode(code.charCodeAt(2));
  if (!code.startsWith("M") || !hasDigits || !(isLeap || code.length === 3) || code === "M00") {
    throw new RangeError(`${code} is not a month code`);
  }
  return code;
}

/** PrepareCalendarFields for a date. */
export function prepareDateFields(bag: PropertyBag): DateFields {
  const day = readField(bag, "day", toPositiveIntegerWithTruncation);
  const month = readField(bag, "month", toPositiveIntegerWithTruncation);
  const monthCode = readMonthCode(bag);
  const year = readField(bag, "year", toIntegerWithTruncation);
  return { day, month, monthCode, year };
}

/** The fields of a property bag that can name a point in a time zone. */
export interface ZonedDateFields {
  readonly date: DateFields;
  readonly timeZone: string | undefined;
}

/** PrepareCalendarFields for the property bag that a `relativeTo` option can be. A date has no use for the time. */
export function prepareZonedDateFields(bag: PropertyBag): ZonedDateFields {
  const day = readField(bag, "day", toPositiveIntegerWithTruncation);
  for (const name of ["hour", "microsecond", "millisecond", "minute"]) readField(bag, name, toIntegerWithTruncation);
  const month = readField(bag, "month", toPositiveIntegerWithTruncation);
  const monthCode = readMonthCode(bag);
  readField(bag, "nanosecond", toIntegerWithTruncation);
  const offset = bag.offset;
  if (offset !== undefined) parseDateTimeUTCOffset(requireString(offset, "offset"));
  readField(bag, "second", toIntegerWithTruncation);
  const timeZoneLike = bag.timeZone;
  const timeZone = timeZoneLike === undefined ? undefined : toTemporalTimeZoneIdentifier(timeZoneLike);
  const year = readField(bag, "year", toIntegerWithTruncation);
  return { date: { day, month, monthCode, year }, timeZone };
}

/** PrepareCalendarFields with ~partial~ and CalendarMergeFields: `month` and `monthCode` replace the month together. */
export function mergeDateFields(date: ISODate, bag: PropertyBag): DateFields {
  const { day, month, monthCode, year } = prepareDateFields(bag);
  if (day === undefined && month === undefined && monthCode === undefined && year === undefined) {
    throw new TypeError("expected an object with at least one date property");
  }
  return {
    day: valueOr(day, date.day),
    month: monthCode === undefined ? valueOr(month, date.month) : month,
    monthCode,
    year: valueOr(year, date.year),
  };
}

/** The month that CalendarResolveFields finds in `month` and `monthCode`. */
function resolveMonth(fields: DateFields): number {
  const { month, monthCode } = fields;
  if (monthCode === undefined) {
    if (month === undefined) throw new TypeError("month or monthCode is required");
    return month;
  }
  const number = Number(monthCode.slice(1, 3));
  if (monthCode.length > 3 || number > 12) throw new RangeError(`the calendar iso8601 has no month ${monthCode}`);
  if (month !== undefined && month !== number) throw new RangeError("month and monthCode differ");
  return number;
}

/** CalendarDateFromFields. */
export function calendarDateFromFields(calendar: string, fields: DateFields, overflow: Overflow): ISODate {
  requireISOCalendar(calendar);
  const { day, year } = fields;
  if (year === undefined) throw new TypeError("year is required");
  if (day === undefined) throw new TypeError("day is required");
  return requireISODateWithinLimits(regulateISODate({ year, month: resolveMonth(fields), day }, overflow));
}
