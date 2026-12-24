// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8520 — the two operations of a calendar on dates and durations, for the ISO 8601 calendar.
import { requireISOCalendar } from "./calendar-id.js";
import { type DurationRecord, createDateDuration } from "./duration-record.js";
import {
  type ISODate,
  addDaysToISODate,
  compareISODate,
  isoDateToEpochDays,
  regulateISODate,
  requireISODateWithinLimits,
} from "./iso-calendar.js";
import { modulo, sign, truncate } from "../shared/mathematical.js";
import type { Overflow } from "./options.js";
import type { TemporalUnit } from "./units.js";

/** The date `months` after `date`, with BalanceISOYearMonth, and RegulateISODate for a day that the month lacks. */
function addMonths(date: ISODate, months: number, overflow: Overflow): ISODate {
  const count = date.year * 12 + date.month - 1 + months;
  const month = modulo(count, 12);
  return regulateISODate({ year: (count - month) / 12, month: month + 1, day: date.day }, overflow);
}

/** CalendarDateAdd. */
export function calendarDateAdd(
  calendar: string,
  date: ISODate,
  duration: DurationRecord,
  overflow: Overflow,
): ISODate {
  requireISOCalendar(calendar);
  const { years, months, weeks, days } = duration;
  return requireISODateWithinLimits(addDaysToISODate(addMonths(date, years * 12 + months, overflow), weeks * 7 + days));
}

/**
 * CalendarDateUntil. The months are the most that do not surpass `two`, where the day of `one` counts as it is, also in
 * a month that lacks it.
 */
export function calendarDateUntil(
  calendar: string,
  one: ISODate,
  two: ISODate,
  largestUnit: TemporalUnit,
): DurationRecord {
  requireISOCalendar(calendar);
  const hasMonths = largestUnit === "year" || largestUnit === "month";
  let months = 0;
  if (hasMonths) {
    const direction = compareISODate(two, one);
    months = (two.year - one.year) * 12 + two.month - one.month;
    if (sign(one.day - two.day) === direction) months -= direction;
  }
  const days = isoDateToEpochDays(two) - isoDateToEpochDays(addMonths(one, months, "constrain"));
  const years = largestUnit === "year" ? truncate(months / 12) : 0;
  const weeks = largestUnit === "week" ? truncate(days / 7) : 0;
  return createDateDuration(years, months - years * 12, weeks, days - weeks * 7);
}
