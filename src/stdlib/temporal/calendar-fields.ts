// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8520 — PrepareCalendarFields and what it feeds: the fields of a property bag, and the date that they name.
// The fields are read in alphabetical order, which a program can observe. It could observe `for … of` over a list of names
// too, through Array.prototype[Symbol.iterator], so the loops count.
import {
  type PropertyBag,
  toIntegerWithTruncation,
  toPositiveIntegerWithTruncation,
  toPrimitive,
  valueOr,
} from "./abstract-ops.js";
import { requireISOCalendar } from "./calendar-id.js";
import { type ISODate, isoYearMonthWithinLimits, regulateISODate, requireISODateWithinLimits } from "./iso-calendar.js";
import type { ISODateTime } from "./iso-date-time.js";
import { parseDateTimeUTCOffset } from "./iso-time-parse.js";
import type { Overflow } from "./options.js";
import { isDigitCode } from "./text-cursor.js";
import { type TimeRecord, regulateTime } from "./time-record.js";
import { toTemporalTimeZoneIdentifier } from "./time-zone.js";

/** A Calendar Fields Record. An absent field is undefined, and the offset is in nanoseconds. */
export interface CalendarFields extends Partial<ISODate>, Partial<TimeRecord> {
  readonly monthCode?: string;
  readonly offset?: number;
  readonly timeZone?: string;
}

export const DATE_FIELDS = ["day", "month", "monthCode", "year"];

export const YEAR_MONTH_FIELDS = ["month", "monthCode", "year"];

export const DATE_TIME_FIELDS = [
  "day",
  "hour",
  "microsecond",
  "millisecond",
  "minute",
  "month",
  "monthCode",
  "nanosecond",
  "second",
  "year",
];

export const ZONED_DATE_TIME_FIELDS = [
  "day",
  "hour",
  "microsecond",
  "millisecond",
  "minute",
  "month",
  "monthCode",
  "nanosecond",
  "offset",
  "second",
  "timeZone",
  "year",
];

/** ToPrimitive with hint string, and the TypeError for any other type. */
function requireString(value: unknown, name: string): string {
  const text = toPrimitive(value, "string");
  if (typeof text !== "string") throw new TypeError(`${name} must be a string`);
  return text;
}

/** ToMonthCode. A code is "M", two digits and, for a leap month, "L". */
function toMonthCode(value: unknown): string {
  const code = requireString(value, "monthCode");
  const isLeap = code.length === 4 && code.endsWith("L");
  const hasDigits = isDigitCode(code.charCodeAt(1)) && isDigitCode(code.charCodeAt(2));
  if (!code.startsWith("M") || !hasDigits || !(isLeap || code.length === 3) || code === "M00") {
    throw new RangeError(`${code} is not a month code`);
  }
  return code;
}

/** The conversion that the table of the Calendar Fields Record names for a field. An offset becomes nanoseconds. */
function convertField(name: string, value: unknown): number | string {
  if (name === "monthCode") return toMonthCode(value);
  if (name === "offset") return parseDateTimeUTCOffset(requireString(value, name));
  if (name === "timeZone") return toTemporalTimeZoneIdentifier(value);
  if (name === "day" || name === "month") return toPositiveIntegerWithTruncation(value);
  return toIntegerWithTruncation(value);
}

/** PrepareCalendarFields. `names` is in alphabetical order, and `required` is the one of them that must not be absent. */
export function prepareCalendarFields(
  bag: PropertyBag,
  names: readonly string[],
  required: string | undefined = undefined,
): CalendarFields {
  const fields: Record<string, number | string> = {};
  for (let index = 0; index < names.length; index++) {
    const name = names[index]!;
    const value = bag[name];
    if (value !== undefined) fields[name] = convertField(name, value);
    else if (name === required) throw new TypeError(`${name} is required`);
  }
  return fields;
}

/** PrepareCalendarFields with ~partial~ and CalendarMergeFields: `month` and `monthCode` replace the month together. */
export function mergeCalendarFields(
  fields: CalendarFields,
  bag: PropertyBag,
  names: readonly string[],
): CalendarFields {
  const merged = prepareCalendarFields(bag, names) as Record<string, unknown>;
  if (Object.keys(merged).length === 0) throw new TypeError("expected an object with at least one of its properties");
  const hasMonth = merged.month !== undefined || merged.monthCode !== undefined;
  for (let index = 0; index < names.length; index++) {
    const name = names[index]!;
    if (merged[name] === undefined && !(name === "month" && hasMonth)) {
      merged[name] = (fields as Record<string, unknown>)[name];
    }
  }
  return merged;
}

/** The month that CalendarResolveFields finds in `month` and `monthCode`. */
function resolveMonth(fields: CalendarFields): number {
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

/** CalendarResolveFields and CalendarDateToISO. */
function calendarDateToISO(calendar: string, fields: CalendarFields, overflow: Overflow): ISODate {
  requireISOCalendar(calendar);
  const { day, year } = fields;
  if (year === undefined) throw new TypeError("year is required");
  if (day === undefined) throw new TypeError("day is required");
  return regulateISODate({ year, month: resolveMonth(fields), day }, overflow);
}

/** CalendarDateFromFields. */
export function calendarDateFromFields(calendar: string, fields: CalendarFields, overflow: Overflow): ISODate {
  return requireISODateWithinLimits(calendarDateToISO(calendar, fields, overflow));
}

/** CalendarYearMonthFromFields: the first day of the month. */
export function calendarYearMonthFromFields(calendar: string, fields: CalendarFields, overflow: Overflow): ISODate {
  const { year, month, monthCode } = fields;
  const date = calendarDateToISO(calendar, { year, month, monthCode, day: 1 }, overflow);
  if (!isoYearMonthWithinLimits(date)) throw new RangeError("year and month are out of range");
  return date;
}

/** CalendarMonthDayFromFields: a date in the leap year 1972. A year in `fields` only decides whether the day exists. */
export function calendarMonthDayFromFields(calendar: string, fields: CalendarFields, overflow: Overflow): ISODate {
  const { year, month, monthCode, day } = fields;
  const date = calendarDateToISO(calendar, { year: valueOr(year, 1972), month, monthCode, day }, overflow);
  return { year: 1972, month: date.month, day: date.day };
}

/** InterpretTemporalDateTimeFields. An absent part of the time is 0. */
export function interpretTemporalDateTimeFields(
  calendar: string,
  fields: CalendarFields,
  overflow: Overflow,
): ISODateTime {
  const isoDate = calendarDateFromFields(calendar, fields, overflow);
  const time = {
    hour: valueOr(fields.hour, 0),
    minute: valueOr(fields.minute, 0),
    second: valueOr(fields.second, 0),
    millisecond: valueOr(fields.millisecond, 0),
    microsecond: valueOr(fields.microsecond, 0),
    nanosecond: valueOr(fields.nanosecond, 0),
  };
  return { isoDate, time: regulateTime(time, overflow) };
}
