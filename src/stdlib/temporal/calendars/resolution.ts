// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9515 — the date that the fields of a property bag name in a calendar other than iso8601 (NonISOResolveFields,
// NonISOCalendarDateToISO, NonISOMonthDayToISOReferenceDate). The results are days from the epoch.
import { rangeError, typeError } from "../../shared/intrinsics.js";
import { max, min } from "../../shared/mathematical.js";
import type { DateFields } from "../calendar-fields.js";
import { EARLIEST_EPOCH_DAY, LATEST_EPOCH_DAY } from "../iso-calendar.js";
import { type MonthCode, monthCodeToString } from "../month-code.js";
import type { Overflow } from "../options.js";
import {
  type CalendarSystem,
  type CalendarYear,
  constrainMonthCode,
  daysInYear,
  firstDayOfMonth,
  fromEpochDays,
  hasLeapMonths,
  isValidMonthCode,
  monthCodeAt,
  positionOfMonthCode,
  requireYearWithinLimits,
  yearContainsMonthCode,
} from "./calendar-system.js";
import { type Eras, findEraByName, toArithmeticYear } from "./eras.js";
import type { Calendar } from "./registry.js";

export type DatePart = "date" | "year-month" | "month-day";

/** The steps of NonISOResolveFields that find what is missing. They come before every check of a value. */
function requireFields(eras: Eras, fields: DateFields, part: DatePart): void {
  const { era, eraYear, year, month, monthCode, day } = fields;
  if (part !== "month-day" || monthCode === undefined || month !== undefined) {
    const hasEraYear = eras.length > 0 && era !== undefined && eraYear !== undefined;
    if (year === undefined && !hasEraYear) throw typeError("year, or era and eraYear, is required");
    if (eras.length > 0 && (era === undefined) !== (eraYear === undefined)) {
      throw typeError("era and eraYear need each other");
    }
  }
  if (part !== "year-month" && day === undefined) throw typeError("day is required");
  if (month === undefined && monthCode === undefined) throw typeError("month or monthCode is required");
}

/** The arithmetic year of `year`, or of `era` and `eraYear`, or undefined for a month and a day alone. */
function resolveYear(eras: Eras, fields: DateFields): number | undefined {
  const { era, eraYear, year } = fields;
  if (eras.length === 0 || era === undefined || eraYear === undefined) return year;
  const found = findEraByName(eras, era);
  if (found === undefined) throw rangeError(`${era} is not an era of the calendar`);
  const arithmeticYear = toArithmeticYear(found, eraYear);
  if (year !== undefined && year !== arithmeticYear) throw rangeError("year and eraYear differ");
  return arithmeticYear;
}

function requireValidMonthCode(system: CalendarSystem, code: MonthCode | undefined): void {
  if (code !== undefined && !isValidMonthCode(system, code)) {
    throw rangeError(`the calendar has no month ${monthCodeToString(code)}`);
  }
}

/** The position of the month that `month` and the code name in a year. */
function resolveMonth(
  system: CalendarSystem,
  calendarYear: CalendarYear,
  { month, monthCode: code }: DateFields,
  overflow: Overflow,
): number {
  const monthsInYear = calendarYear.monthLengths.length;
  if (code !== undefined) {
    const position = positionOfMonthCode(calendarYear, constrainMonthCode(system, calendarYear, code));
    if (month !== undefined && month !== position) throw rangeError("month and monthCode differ");
    if (overflow === "reject" && !yearContainsMonthCode(calendarYear, code)) {
      throw rangeError("the year does not have this leap month");
    }
    return position;
  }
  if (overflow === "reject" && month! > monthsInYear) throw rangeError("the year does not have this month");
  return min(month!, monthsInYear);
}

/** A day that is at most `length`, or a RangeError. */
function regulateDay(day: number, length: number, overflow: Overflow): number {
  if (overflow === "reject" && day > length) throw rangeError("the month does not have this day");
  return min(day, length);
}

/** CalendarDateToISO after CalendarResolveFields. The day of a year and month is the first. */
export function dateFromFields(
  { system, eras }: Calendar,
  fields: DateFields,
  part: "date" | "year-month",
  overflow: Overflow,
): number {
  requireFields(eras, fields, part);
  const year = resolveYear(eras, fields)!;
  requireValidMonthCode(system, fields.monthCode);
  requireYearWithinLimits(year);
  const calendarYear = system.yearAt(year);
  const month = resolveMonth(system, calendarYear, fields, overflow);
  const day = part === "date" ? fields.day! : 1;
  return firstDayOfMonth(calendarYear, month) + regulateDay(day, calendarYear.monthLengths[month - 1]!, overflow) - 1;
}

/** The days 1900-01-01, 1972-12-31 and 2035-12-31, between which every reference date lies. */
const EARLIEST_REFERENCE = -25567;
const PREFERRED_REFERENCE = 1095;
const LATEST_REFERENCE = 24105;

/** The day on which the month and day occur in `year`, or undefined. */
function findDayInYear(calendarYear: CalendarYear, code: MonthCode, day: number): number | undefined {
  if (!yearContainsMonthCode(calendarYear, code)) return undefined;
  const month = positionOfMonthCode(calendarYear, code);
  if (day > calendarYear.monthLengths[month - 1]!) return undefined;
  return firstDayOfMonth(calendarYear, month) + day - 1;
}

/** The latest date with the month and day from 1900 to 1972, or else the earliest from 1973 to 2035, or undefined. */
function findReferenceDay(system: CalendarSystem, code: MonthCode, day: number): number | undefined {
  const firstYear = fromEpochDays(system, EARLIEST_REFERENCE).year;
  const middleYear = fromEpochDays(system, PREFERRED_REFERENCE).year;
  const lastYear = fromEpochDays(system, LATEST_REFERENCE).year;
  for (let year = middleYear; year >= firstYear; year--) {
    const found = findDayInYear(system.yearAt(year), code, day);
    if (found !== undefined && found >= EARLIEST_REFERENCE && found <= PREFERRED_REFERENCE) return found;
  }
  for (let year = middleYear; year <= lastYear; year++) {
    const found = findDayInYear(system.yearAt(year), code, day);
    if (found !== undefined && found > PREFERRED_REFERENCE && found <= LATEST_REFERENCE) return found;
  }
  return undefined;
}

/**
 * The most days that a month has in any year. For the leap months of China and Korea that is 30 by the specification, also
 * where none of that length is known.
 */
function longestMonth(system: CalendarSystem, code: MonthCode): number {
  if (hasLeapMonths(system) && system.onlyLeapMonth === 0) return 30;
  let longest = 0;
  // Leap years and leap months return within 30 years in every other calendar.
  const lastYear = fromEpochDays(system, PREFERRED_REFERENCE).year;
  for (let year = lastYear - 30; year <= lastYear; year++) {
    const calendarYear = system.yearAt(year);
    if (yearContainsMonthCode(calendarYear, code)) {
      longest = max(longest, calendarYear.monthLengths[positionOfMonthCode(calendarYear, code) - 1]!);
    }
  }
  return longest;
}

/** Whether a year reaches into the days that Temporal has. */
function hasDateWithinLimits(year: CalendarYear): boolean {
  return year.firstDay <= LATEST_EPOCH_DAY && year.firstDay + daysInYear(year) > EARLIEST_EPOCH_DAY;
}

/** The month and day that the fields name: as they are, or in the year that is among the fields. */
function resolveMonthDay(
  system: CalendarSystem,
  year: number | undefined,
  fields: DateFields,
  overflow: Overflow,
): { readonly code: MonthCode; readonly day: number } {
  if (year === undefined) {
    const code = fields.monthCode!;
    return { code, day: regulateDay(fields.day!, longestMonth(system, code), overflow) };
  }
  requireYearWithinLimits(year);
  const calendarYear = system.yearAt(year);
  if (!hasDateWithinLimits(calendarYear)) throw rangeError("year is out of range");
  const month = resolveMonth(system, calendarYear, fields, overflow);
  const day = regulateDay(fields.day!, calendarYear.monthLengths[month - 1]!, overflow);
  return { code: monthCodeAt(calendarYear, month), day };
}

/** CalendarMonthDayToISOReferenceDate after CalendarResolveFields. */
export function monthDayFromFields({ system, eras }: Calendar, fields: DateFields, overflow: Overflow): number {
  requireFields(eras, fields, "month-day");
  const year = resolveYear(eras, fields);
  requireValidMonthCode(system, fields.monthCode);
  const { code, day } = resolveMonthDay(system, year, fields, overflow);
  const found = findReferenceDay(system, code, day);
  if (found !== undefined) return found;
  // Only a leap month of China or Korea can be missing: the month that it repeats takes its place.
  if (overflow === "reject") throw rangeError("the leap month is not known to have this day");
  return findReferenceDay(system, code - 1, day)!;
}
