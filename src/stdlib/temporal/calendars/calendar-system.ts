// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9515 — what a calendar other than iso8601 is made of, and the dates that follow from it. A calendar describes one
// year at a time: its first day and the lengths of its months. All else is the same for every calendar.
import { rangeError } from "../../shared/intrinsics.js";
import { floor, modulo } from "../../shared/mathematical.js";
import { type MonthCode, createMonthCode, isLeapMonthCode, monthOfCode } from "../month-code.js";

/** One year. A day is counted from the epoch, as in ISODateToEpochDays. */
export interface CalendarYear {
  readonly firstDay: number;
  readonly monthLengths: readonly number[];
  /** The position of the leap month, or 0. A leap day is no leap month. */
  readonly leapMonth: number;
}

export interface CalendarSystem {
  readonly yearAt: (year: number) => CalendarYear;
  /** The first day of the year 0, nearly, and the mean length of a year. They find the year of a day. */
  readonly epoch: number;
  readonly meanYear: number;
  /** The days of a year that is no leap year, for a calendar whose leap years have a day more. */
  readonly commonYear: number;
  /** The months of a year, not counting a leap month. */
  readonly monthsPerYear: number;
  /** The mean length of a month in a calendar with leap months, and 0 in one without. */
  readonly meanMonth: number;
  /** The code of the one month that can be a leap month, or 0 where every month can. */
  readonly onlyLeapMonth: number;
}

/** The mean length of a year of the Gregorian calendar. */
export const GREGORIAN_YEAR = 365.2425;

/** The mean time between two new moons. */
export const LUNAR_MONTH = 29.530588861;

/** No calendar reaches a date of Temporal beyond this year, before or after its epoch. */
const YEAR_LIMIT = 300000;

export function requireYearWithinLimits(year: number): void {
  if (!(year > -YEAR_LIMIT && year < YEAR_LIMIT)) throw rangeError("year is out of range");
}

/** A date by its year, the position of its month in that year, and its day. */
export interface CalendarDay {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

export function hasLeapMonths(system: CalendarSystem): boolean {
  return system.meanMonth !== 0;
}

/**
 * The months of a year of the moon: 29 days, and one more where `bits` has the bit of the month. The array has its length
 * from the start, because a write to an index that it lacks would ask Array.prototype.
 */
export function createMonthLengths(hasLeapMonth: boolean, bits: number): number[] {
  const lengths = hasLeapMonth ? [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let index = 0; index < lengths.length; index++) lengths[index] = 29 + ((bits >> index) & 1);
  return lengths;
}

/** The first day of the month at `month`. That of the position after the last month is the first day of the next year. */
export function firstDayOfMonth(year: CalendarYear, month: number): number {
  let day = year.firstDay;
  for (let index = 1; index < month; index++) day += year.monthLengths[index - 1]!;
  return day;
}

export function daysInYear(year: CalendarYear): number {
  return firstDayOfMonth(year, year.monthLengths.length + 1) - year.firstDay;
}

export function toEpochDays(system: CalendarSystem, date: CalendarDay): number {
  return firstDayOfMonth(system.yearAt(date.year), date.month) + date.day - 1;
}

/** The date of a day. The guess of the year is at most a few years off, since no calendar strays far from its mean. */
export function fromEpochDays(system: CalendarSystem, epochDays: number): CalendarDay {
  let year = floor((epochDays - system.epoch) / system.meanYear);
  let found = system.yearAt(year);
  while (epochDays < found.firstDay) found = system.yearAt(--year);
  while (epochDays >= found.firstDay + daysInYear(found)) found = system.yearAt(++year);
  let month = 1;
  let day = epochDays - found.firstDay + 1;
  while (day > found.monthLengths[month - 1]!) day -= found.monthLengths[month++ - 1]!;
  return { year, month, day };
}

/** The code of the month at a position. */
export function monthCodeAt(year: CalendarYear, month: number): MonthCode {
  const { leapMonth } = year;
  const isAfterLeapMonth = leapMonth !== 0 && month >= leapMonth;
  return createMonthCode(isAfterLeapMonth ? month - 1 : month, month === leapMonth);
}

/** IsValidMonthCodeForCalendar. */
export function isValidMonthCode(system: CalendarSystem, code: MonthCode): boolean {
  const month = monthOfCode(code);
  if (!isLeapMonthCode(code)) return month <= system.monthsPerYear;
  if (!hasLeapMonths(system)) return false;
  return system.onlyLeapMonth === 0 ? month <= system.monthsPerYear : system.onlyLeapMonth === code;
}

/** YearContainsMonthCode for a valid code. */
export function yearContainsMonthCode(year: CalendarYear, code: MonthCode): boolean {
  return !isLeapMonthCode(code) || (year.leapMonth !== 0 && monthCodeAt(year, year.leapMonth) === code);
}

/**
 * ConstrainMonthCode with ~constrain~. A leap month that the year lacks becomes the month that it repeats, except in the
 * Hebrew calendar, whose leap month comes before the month that it belongs to.
 */
export function constrainMonthCode(system: CalendarSystem, year: CalendarYear, code: MonthCode): MonthCode {
  if (yearContainsMonthCode(year, code)) return code;
  return system.onlyLeapMonth === 0 ? code - 1 : code + 1;
}

/** MonthCodeToOrdinal for a code that the year contains. */
export function positionOfMonthCode(year: CalendarYear, code: MonthCode): number {
  const month = monthOfCode(code);
  if (isLeapMonthCode(code)) return month + 1;
  return year.leapMonth !== 0 && month >= year.leapMonth ? month + 1 : month;
}

/** The middle of a month, as a day of the mean calendar of the moon. */
function middleOfMonth(system: CalendarSystem, { year, month }: CalendarDay): number {
  return firstDayOfMonth(system.yearAt(year), month) + system.meanMonth / 2;
}

/**
 * The month `months` after that of `date` (BalanceNonISODate); the day has no meaning. With leap months, a month lies so
 * near to its place in the mean calendar of the moon that the day in the middle of that place is in it.
 */
export function addCalendarMonths(system: CalendarSystem, date: CalendarDay, months: number): CalendarDay {
  if (months === 0) return date;
  if (hasLeapMonths(system)) {
    requireYearWithinLimits(date.year + months / 13);
    return fromEpochDays(system, floor(middleOfMonth(system, date) + months * system.meanMonth));
  }
  const count = date.year * system.monthsPerYear + date.month - 1 + months;
  const index = modulo(count, system.monthsPerYear);
  return { year: (count - index) / system.monthsPerYear, month: index + 1, day: 1 };
}

/** The number of months from one month to another. */
export function monthsBetween(system: CalendarSystem, one: CalendarDay, two: CalendarDay): number {
  if (!hasLeapMonths(system)) return (two.year - one.year) * system.monthsPerYear + two.month - one.month;
  return floor((middleOfMonth(system, two) - middleOfMonth(system, one)) / system.meanMonth + 0.5);
}
