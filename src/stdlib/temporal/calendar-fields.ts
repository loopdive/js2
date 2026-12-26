// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8520 — PrepareCalendarFields and what it feeds: the fields of a property bag, and the date that they name.
// The fields are read in alphabetical order, which a program can observe. It could observe `for … of` over a list of names
// too, through Array.prototype[Symbol.iterator], so the loops count.
import { toIntegerWithTruncation, toPositiveIntegerWithTruncation, toPrimitive, valueOr } from "./abstract-ops.js";
import { dateOf, monthCodeOf } from "./calendar-getters.js";
import { findCalendar } from "./calendars/registry.js";
import { type DatePart, dateFromFields, monthDayFromFields } from "./calendars/resolution.js";
import { type PropertyBag } from "../shared/get-option.js";
import { rangeError, typeError } from "../shared/intrinsics.js";
import {
  type ISODate,
  epochDaysToISODate,
  isoYearMonthWithinLimits,
  regulateISODate,
  requireISODateWithinLimits,
} from "./iso-calendar.js";
import type { ISODateTime } from "./iso-date-time.js";
import { parseDateTimeUTCOffset } from "./iso-time-parse.js";
import { type MonthCode, isLeapMonthCode, monthCodeToString, monthOfCode, parseMonthCode } from "./month-code.js";
import type { Overflow } from "./options.js";
import type { PlainDateSlots } from "./slots.js";
import { type TimeRecord, regulateTime } from "./time-record.js";
import { toTemporalTimeZoneIdentifier } from "./time-zone.js";

export type FieldName = keyof CalendarFields;
type Unset<Fields> = { readonly [Name in keyof Fields]: Fields[Name] | undefined };

/** The fields that name a date. An absent one is undefined: a missing one would be read from `Object.prototype`. */
export interface DateFields extends Unset<ISODate> {
  readonly era: string | undefined;
  readonly eraYear: number | undefined;
  readonly monthCode: MonthCode | undefined;
}

/** A Calendar Fields Record, complete in the same way. The offset is in nanoseconds. */
export interface CalendarFields extends DateFields, Unset<TimeRecord> {
  readonly offset: number | undefined;
  readonly timeZone: string | undefined;
}

const ABSENT_DATE: DateFields = {
  day: undefined,
  era: undefined,
  eraYear: undefined,
  month: undefined,
  monthCode: undefined,
  year: undefined,
};
const ABSENT_TIME: Unset<TimeRecord> = {
  hour: undefined,
  minute: undefined,
  second: undefined,
  millisecond: undefined,
  microsecond: undefined,
  nanosecond: undefined,
};

/** The fields of a date with a time, and with the offset of a ZonedDateTime. */
export function createCalendarFields(
  date: DateFields,
  time: Unset<TimeRecord>,
  offset: number | undefined,
): CalendarFields {
  return {
    day: date.day,
    era: date.era,
    eraYear: date.eraYear,
    hour: time.hour,
    microsecond: time.microsecond,
    millisecond: time.millisecond,
    minute: time.minute,
    month: date.month,
    monthCode: date.monthCode,
    nanosecond: time.nanosecond,
    offset,
    second: time.second,
    timeZone: undefined,
    year: date.year,
  };
}

/**
 * ISODateToFields. In iso8601 the month stands for itself. In another calendar its code does, because the months of two
 * years need not be the same.
 */
export function toDateFields(slots: PlainDateSlots, part: DatePart): DateFields {
  const date = dateOf(slots);
  const isISO = slots.calendar === "iso8601";
  return {
    day: part === "year-month" ? undefined : date.day,
    era: undefined,
    eraYear: undefined,
    month: isISO ? date.month : undefined,
    monthCode: isISO ? undefined : monthCodeOf(slots),
    year: part === "month-day" ? undefined : date.year,
  };
}

/** The fields of a month with a day, of which one of the two was not in `date`. */
export function withDay(date: DateFields, day: number | undefined): DateFields {
  return { day, era: date.era, eraYear: date.eraYear, month: date.month, monthCode: date.monthCode, year: date.year };
}

/** The fields of a month and day with the year that is in `date`. */
export function withYear(date: DateFields, { era, eraYear, year }: DateFields): DateFields {
  return { day: date.day, era, eraYear, month: date.month, monthCode: date.monthCode, year };
}

export const DATE_FIELDS: readonly (keyof DateFields)[] = ["day", "era", "eraYear", "month", "monthCode", "year"];

export const ZONED_DATE_TIME_FIELDS: readonly FieldName[] = [
  "day",
  "era",
  "eraYear",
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

/** The fields that `with` of ZonedDateTime can change: a time zone among them is an error. */
export const DATE_TIME_AND_OFFSET_FIELDS = ZONED_DATE_TIME_FIELDS.filter((name) => name !== "timeZone");

export const DATE_TIME_FIELDS = DATE_TIME_AND_OFFSET_FIELDS.filter((name) => name !== "offset");

export const YEAR_FIELDS: readonly (keyof DateFields)[] = ["era", "eraYear", "year"];

export const YEAR_MONTH_FIELDS: readonly (keyof DateFields)[] = ["era", "eraYear", "month", "monthCode", "year"];

/** ToPrimitive with hint string, and the TypeError for any other type. */
function requireString(value: unknown, name: string): string {
  const text = toPrimitive(value, "string");
  if (typeof text !== "string") throw typeError(`${name} must be a string`);
  return text;
}

/** The conversion that the table of the Calendar Fields Record names for a field. An offset becomes nanoseconds. */
function convertField(name: FieldName, value: unknown): number | string {
  if (name === "monthCode") return parseMonthCode(requireString(value, name));
  if (name === "era") return `${value}`;
  if (name === "offset") return parseDateTimeUTCOffset(requireString(value, name));
  if (name === "timeZone") return toTemporalTimeZoneIdentifier(value);
  if (name === "day" || name === "month") return toPositiveIntegerWithTruncation(value);
  return toIntegerWithTruncation(value);
}

/** CalendarSupportsEra. */
function hasEras(calendar: string): boolean {
  const other = findCalendar(calendar);
  return other !== undefined && other.eras.length > 0;
}

/**
 * PrepareCalendarFields. `names` is in alphabetical order, and `required` is the one of them that must not be absent. The
 * names of the era are read only in a calendar that has eras (CalendarExtraFields).
 */
export function prepareCalendarFields(
  calendar: string,
  bag: PropertyBag,
  names: readonly FieldName[],
  required: FieldName | undefined = undefined,
): CalendarFields {
  const fields = createCalendarFields(ABSENT_DATE, ABSENT_TIME, undefined) as Record<FieldName, unknown>;
  const readsEra = hasEras(calendar);
  for (let index = 0; index < names.length; index++) {
    const name = names[index]!;
    if (!readsEra && (name === "era" || name === "eraYear")) continue;
    const value = bag[name];
    if (value !== undefined) fields[name] = convertField(name, value);
    else if (name === required) throw typeError(`${name} is required`);
  }
  return fields as CalendarFields;
}

/**
 * PrepareCalendarFields with ~partial~ and CalendarMergeFields. A change replaces the fields that say the same in another
 * way: `month` and `monthCode`, and a year with its era. `fields` has no era, for which its year stands.
 */
export function mergeCalendarFields<Name extends FieldName>(
  calendar: string,
  fields: Pick<CalendarFields, Name>,
  bag: PropertyBag,
  names: readonly Name[],
): CalendarFields {
  const merged = prepareCalendarFields(calendar, bag, names) as Record<FieldName, unknown>;
  const hasMonth = merged.month !== undefined || merged.monthCode !== undefined;
  const hasYear = merged.year !== undefined || merged.era !== undefined || merged.eraYear !== undefined;
  let isEmpty = true;
  for (let index = 0; index < names.length; index++) {
    const name = names[index]!;
    if (merged[name] !== undefined) isEmpty = false;
    else if (name === "month" || name === "monthCode" ? !hasMonth : name !== "year" || !hasYear) {
      merged[name] = fields[name];
    }
  }
  if (isEmpty) throw typeError("expected an object with at least one of its properties");
  return merged as CalendarFields;
}

/** The month that CalendarResolveFields finds in `month` and `monthCode`, in iso8601. */
function resolveISOMonth(fields: DateFields): number {
  const { month, monthCode } = fields;
  if (monthCode === undefined) {
    if (month === undefined) throw typeError("month or monthCode is required");
    return month;
  }
  const number = monthOfCode(monthCode);
  if (isLeapMonthCode(monthCode) || number > 12) {
    throw rangeError(`the calendar iso8601 has no month ${monthCodeToString(monthCode)}`);
  }
  if (month !== undefined && month !== number) throw rangeError("month and monthCode differ");
  return number;
}

/** CalendarResolveFields and CalendarDateToISO for iso8601. */
function isoDateFromFields(fields: DateFields, overflow: Overflow): ISODate {
  const { day, year } = fields;
  if (year === undefined) throw typeError("year is required");
  if (day === undefined) throw typeError("day is required");
  return regulateISODate({ year, month: resolveISOMonth(fields), day }, overflow);
}

/** CalendarDateFromFields. */
export function calendarDateFromFields(calendar: string, fields: DateFields, overflow: Overflow): ISODate {
  const other = findCalendar(calendar);
  return requireISODateWithinLimits(
    other === undefined
      ? isoDateFromFields(fields, overflow)
      : epochDaysToISODate(dateFromFields(other, fields, "date", overflow)),
  );
}

/** CalendarYearMonthFromFields: the first day of the month. */
export function calendarYearMonthFromFields(calendar: string, fields: DateFields, overflow: Overflow): ISODate {
  const other = findCalendar(calendar);
  const date =
    other === undefined
      ? isoDateFromFields(withDay(fields, 1), overflow)
      : epochDaysToISODate(dateFromFields(other, fields, "year-month", overflow));
  if (!isoYearMonthWithinLimits(date)) throw rangeError("year and month are out of range");
  return date;
}

/** CalendarMonthDayFromFields. In iso8601 the year is 1972, and one in `fields` only decides whether the day exists. */
export function calendarMonthDayFromFields(calendar: string, fields: DateFields, overflow: Overflow): ISODate {
  const other = findCalendar(calendar);
  if (other !== undefined) return epochDaysToISODate(monthDayFromFields(other, fields, overflow));
  const { month, monthCode, day } = fields;
  const year = valueOr(fields.year, 1972);
  const date = isoDateFromFields({ day, era: undefined, eraYear: undefined, month, monthCode, year }, overflow);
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
