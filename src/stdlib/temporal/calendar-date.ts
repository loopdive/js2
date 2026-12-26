// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8520 — the two operations of a calendar on dates and durations.
import { type YearsAndMonths, addYearsAndMonths, yearsAndMonthsUntil } from "./calendars/arithmetic.js";
import { findCalendar } from "./calendars/registry.js";
import { type DurationRecord, createDateDuration } from "./duration-record.js";
import {
  type ISODate,
  compareISODate,
  epochDaysToISODate,
  isoDateToEpochDays,
  regulateISODate,
  requireISODateWithinLimits,
} from "./iso-calendar.js";
import { modulo, sign, truncate } from "../shared/mathematical.js";
import type { Overflow } from "./options.js";
import type { TemporalUnit } from "./units.js";

const NO_MONTHS: YearsAndMonths = { years: 0, months: 0 };

/** The day `months` after `date`, with BalanceISOYearMonth, and RegulateISODate for a day that the month lacks. */
function addMonths(date: ISODate, months: number, overflow: Overflow): number {
  const count = date.year * 12 + date.month - 1 + months;
  const month = modulo(count, 12);
  return isoDateToEpochDays(regulateISODate({ year: (count - month) / 12, month: month + 1, day: date.day }, overflow));
}

/** The day `years` and `months` after `date` in the calendar. */
function addToDate(calendar: string, date: ISODate, years: number, months: number, overflow: Overflow): number {
  const other = findCalendar(calendar);
  if (other === undefined) return addMonths(date, years * 12 + months, overflow);
  return addYearsAndMonths(other.system, isoDateToEpochDays(date), years, months, overflow);
}

/** CalendarDateAdd. */
export function calendarDateAdd(
  calendar: string,
  date: ISODate,
  duration: DurationRecord,
  overflow: Overflow,
): ISODate {
  const { years, months, weeks, days } = duration;
  const start = addToDate(calendar, date, years, months, overflow);
  return requireISODateWithinLimits(epochDaysToISODate(start + weeks * 7 + days));
}

/** The most months that do not surpass `two`, where the day of `one` counts as it is, also in a month that lacks it. */
function monthsUntil(one: ISODate, two: ISODate): number {
  const direction = compareISODate(two, one);
  const months = (two.year - one.year) * 12 + two.month - one.month;
  return sign(one.day - two.day) === direction ? months - direction : months;
}

/** The years and months of CalendarDateUntil. Years count only where they are the largest unit. */
function yearsAndMonthsBetween(calendar: string, one: ISODate, two: ISODate, hasYears: boolean): YearsAndMonths {
  const other = findCalendar(calendar);
  if (other !== undefined) {
    return yearsAndMonthsUntil(other.system, isoDateToEpochDays(one), isoDateToEpochDays(two), hasYears);
  }
  const months = monthsUntil(one, two);
  const years = hasYears ? truncate(months / 12) : 0;
  return { years, months: months - years * 12 };
}

/** CalendarDateUntil. */
export function calendarDateUntil(
  calendar: string,
  one: ISODate,
  two: ISODate,
  largestUnit: TemporalUnit,
): DurationRecord {
  const hasYears = largestUnit === "year";
  const { years, months } =
    hasYears || largestUnit === "month" ? yearsAndMonthsBetween(calendar, one, two, hasYears) : NO_MONTHS;
  const days = isoDateToEpochDays(two) - addToDate(calendar, one, years, months, "constrain");
  const weeks = largestUnit === "week" ? truncate(days / 7) : 0;
  return createDateDuration(years, months, weeks, days - weeks * 7);
}
