// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9515 — sums and differences of dates in a calendar other than iso8601 (NonISODateAdd, NonISODateUntil).
import { rangeError } from "../../shared/intrinsics.js";
import { min, sign } from "../../shared/mathematical.js";
import type { MonthCode } from "../month-code.js";
import type { Overflow } from "../options.js";
import {
  type CalendarDay,
  type CalendarSystem,
  addCalendarMonths,
  constrainMonthCode,
  firstDayOfMonth,
  fromEpochDays,
  monthCodeAt,
  monthsBetween,
  positionOfMonthCode,
  requireYearWithinLimits,
  yearContainsMonthCode,
} from "./calendar-system.js";

/** The month `years` after that of `date`, or the one that stands in for a leap month that the year lacks. */
function addCalendarYears(
  system: CalendarSystem,
  date: CalendarDay,
  code: MonthCode,
  years: number,
  overflow: Overflow,
): CalendarDay {
  const year = date.year + years;
  requireYearWithinLimits(year);
  const calendarYear = system.yearAt(year);
  if (overflow === "reject" && !yearContainsMonthCode(calendarYear, code)) {
    throw rangeError("the year does not have this leap month");
  }
  const month = positionOfMonthCode(calendarYear, constrainMonthCode(system, calendarYear, code));
  return { year, month, day: 1 };
}

/** The day `day` of a month, or the last one where the month is too short. */
function dayInMonth(system: CalendarSystem, { year, month }: CalendarDay, day: number, overflow: Overflow): number {
  requireYearWithinLimits(year);
  const calendarYear = system.yearAt(year);
  const length = calendarYear.monthLengths[month - 1]!;
  if (overflow === "reject" && day > length) throw rangeError("the month does not have this day");
  return firstDayOfMonth(calendarYear, month) + min(day, length) - 1;
}

/** The years and months of NonISODateAdd, from a day to a day. */
export function addYearsAndMonths(
  system: CalendarSystem,
  epochDays: number,
  years: number,
  months: number,
  overflow: Overflow,
): number {
  const date = fromEpochDays(system, epochDays);
  const code = monthCodeAt(system.yearAt(date.year), date.month);
  const inYear = addCalendarYears(system, date, code, years, overflow);
  return dayInMonth(system, addCalendarMonths(system, inYear, months), date.day, overflow);
}

/**
 * The most whole years that do not surpass `two`. The month must not pass that of `two` by its code, and neither must the
 * month that stands in for it in the year of `two`.
 */
function countYears(system: CalendarSystem, one: CalendarDay, two: CalendarDay, direction: number): number {
  const years = two.year - one.year;
  if (years === 0) return 0;
  const code = monthCodeAt(system.yearAt(one.year), one.month);
  const months = code - monthCodeAt(system.yearAt(two.year), two.month);
  const constrainedMonths = addCalendarYears(system, one, code, years, "constrain").month - two.month;
  const days = one.day - two.day;
  const isBeyond = (months || days) * direction > 0 || (constrainedMonths || days) * direction > 0;
  return isBeyond ? years - direction : years;
}

export interface YearsAndMonths {
  readonly years: number;
  readonly months: number;
}

/** The years and months of NonISODateUntil: the most that do not surpass the day `two`. */
export function yearsAndMonthsUntil(
  system: CalendarSystem,
  oneDays: number,
  twoDays: number,
  hasYears: boolean,
): YearsAndMonths {
  const direction = sign(twoDays - oneDays);
  const one = fromEpochDays(system, oneDays);
  const two = fromEpochDays(system, twoDays);
  const years = hasYears ? countYears(system, one, two, direction) : 0;
  const code = monthCodeAt(system.yearAt(one.year), one.month);
  const months = monthsBetween(system, addCalendarYears(system, one, code, years, "constrain"), two);
  return { years, months: (one.day - two.day) * direction > 0 ? months - direction : months };
}
