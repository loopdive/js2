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
import { isDigit } from "./ascii.js";
import { requireISOCalendar } from "./calendar-id.js";
import { rangeError, sliceText, typeError } from "./intrinsics.js";
import { type ISODate, isoYearMonthWithinLimits, regulateISODate, requireISODateWithinLimits } from "./iso-calendar.js";
import type { ISODateTime } from "./iso-date-time.js";
import { parseDateTimeUTCOffset } from "./iso-time-parse.js";
import type { Overflow } from "./options.js";
import { type TimeRecord, regulateTime } from "./time-record.js";
import { toTemporalTimeZoneIdentifier } from "./time-zone.js";

export type FieldName = keyof CalendarFields;
type Unset<Fields> = { readonly [Name in keyof Fields]: Fields[Name] | undefined };

/** The fields that name a date. An absent one is undefined: a missing one would be read from `Object.prototype`. */
export interface DateFields extends Unset<ISODate> {
  readonly monthCode: string | undefined;
}

/** A Calendar Fields Record, complete in the same way. The offset is in nanoseconds. */
export interface CalendarFields extends DateFields, Unset<TimeRecord> {
  readonly offset: number | undefined;
  readonly timeZone: string | undefined;
}

const ABSENT_DATE: Unset<ISODate> = { year: undefined, month: undefined, day: undefined };
const ABSENT_TIME: Unset<TimeRecord> = {
  hour: undefined,
  minute: undefined,
  second: undefined,
  millisecond: undefined,
  microsecond: undefined,
  nanosecond: undefined,
};

/** ISODateToFields, with the time and the offset of a ZonedDateTime. */
export function createCalendarFields(
  date: Unset<ISODate>,
  time: Unset<TimeRecord>,
  offset: number | undefined,
): CalendarFields {
  return {
    day: date.day,
    hour: time.hour,
    microsecond: time.microsecond,
    millisecond: time.millisecond,
    minute: time.minute,
    month: date.month,
    monthCode: undefined,
    nanosecond: time.nanosecond,
    offset,
    second: time.second,
    timeZone: undefined,
    year: date.year,
  };
}

/** ISODateToFields. A type without a year or a day leaves it undefined. */
export function isoDateToFields(date: Unset<ISODate>): CalendarFields {
  return createCalendarFields(date, ABSENT_TIME, undefined);
}

export const DATE_FIELDS: readonly FieldName[] = ["day", "month", "monthCode", "year"];

/** The fields that `with` of ZonedDateTime can change: a time zone among them is an error. */
export const DATE_TIME_AND_OFFSET_FIELDS: readonly FieldName[] = [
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
  "year",
];

export const YEAR_MONTH_FIELDS: readonly FieldName[] = ["month", "monthCode", "year"];

export const DATE_TIME_FIELDS: readonly FieldName[] = [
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

export const ZONED_DATE_TIME_FIELDS: readonly FieldName[] = [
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
  if (typeof text !== "string") throw typeError(`${name} must be a string`);
  return text;
}

/** ToMonthCode. A code is "M", two digits and, for a leap month, "L". */
function toMonthCode(value: unknown): string {
  const code = requireString(value, "monthCode");
  const isLeap = code.length === 4 && code[3] === "L";
  if (isLeap || code.length === 3) {
    if (code[0] === "M" && isDigit(code[1]!) && isDigit(code[2]!) && code !== "M00") return code;
  }
  throw rangeError(`${code} is not a month code`);
}

/** The conversion that the table of the Calendar Fields Record names for a field. An offset becomes nanoseconds. */
function convertField(name: FieldName, value: unknown): number | string {
  if (name === "monthCode") return toMonthCode(value);
  if (name === "offset") return parseDateTimeUTCOffset(requireString(value, name));
  if (name === "timeZone") return toTemporalTimeZoneIdentifier(value);
  if (name === "day" || name === "month") return toPositiveIntegerWithTruncation(value);
  return toIntegerWithTruncation(value);
}

/** PrepareCalendarFields. `names` is in alphabetical order, and `required` is the one of them that must not be absent. */
export function prepareCalendarFields(
  bag: PropertyBag,
  names: readonly FieldName[],
  required: FieldName | undefined = undefined,
): CalendarFields {
  const fields = createCalendarFields(ABSENT_DATE, ABSENT_TIME, undefined) as Record<FieldName, unknown>;
  for (let index = 0; index < names.length; index++) {
    const name = names[index]!;
    const value = bag[name];
    if (value !== undefined) fields[name] = convertField(name, value);
    else if (name === required) throw typeError(`${name} is required`);
  }
  return fields as CalendarFields;
}

/** PrepareCalendarFields with ~partial~ and CalendarMergeFields: `month` and `monthCode` replace the month together. */
export function mergeCalendarFields(
  fields: CalendarFields,
  bag: PropertyBag,
  names: readonly FieldName[],
): CalendarFields {
  const merged = prepareCalendarFields(bag, names) as Record<FieldName, unknown>;
  const hasMonth = merged.month !== undefined || merged.monthCode !== undefined;
  let isEmpty = true;
  for (let index = 0; index < names.length; index++) {
    const name = names[index]!;
    if (merged[name] !== undefined) isEmpty = false;
    else if (name !== "month" || !hasMonth) merged[name] = fields[name];
  }
  if (isEmpty) throw typeError("expected an object with at least one of its properties");
  return merged as CalendarFields;
}

/** The month that CalendarResolveFields finds in `month` and `monthCode`. */
function resolveMonth(fields: DateFields): number {
  const { month, monthCode } = fields;
  if (monthCode === undefined) {
    if (month === undefined) throw typeError("month or monthCode is required");
    return month;
  }
  const number = +sliceText(monthCode, 1, 3);
  if (monthCode.length > 3 || number > 12) throw rangeError(`the calendar iso8601 has no month ${monthCode}`);
  if (month !== undefined && month !== number) throw rangeError("month and monthCode differ");
  return number;
}

/** CalendarResolveFields and CalendarDateToISO. */
function calendarDateToISO(calendar: string, fields: DateFields, overflow: Overflow): ISODate {
  requireISOCalendar(calendar);
  const { day, year } = fields;
  if (year === undefined) throw typeError("year is required");
  if (day === undefined) throw typeError("day is required");
  return regulateISODate({ year, month: resolveMonth(fields), day }, overflow);
}

/** CalendarDateFromFields. */
export function calendarDateFromFields(calendar: string, fields: DateFields, overflow: Overflow): ISODate {
  return requireISODateWithinLimits(calendarDateToISO(calendar, fields, overflow));
}

/** CalendarYearMonthFromFields: the first day of the month. */
export function calendarYearMonthFromFields(calendar: string, fields: DateFields, overflow: Overflow): ISODate {
  const { year, month, monthCode } = fields;
  const date = calendarDateToISO(calendar, { year, month, monthCode, day: 1 }, overflow);
  if (!isoYearMonthWithinLimits(date)) throw rangeError("year and month are out of range");
  return date;
}

/** CalendarMonthDayFromFields: a date in the leap year 1972. A year in `fields` only decides whether the day exists. */
export function calendarMonthDayFromFields(calendar: string, fields: DateFields, overflow: Overflow): ISODate {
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
