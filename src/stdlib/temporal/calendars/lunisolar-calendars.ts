// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9515 — the calendars of China and Korea. Their published years stand in tables. Beyond them, where the specification
// leaves the approximation open, the moon and the sun move evenly: a month begins on the day of a mean new moon, and the
// month without one of the 12 mean solar terms is the leap month.
import { isoDateToEpochDays } from "../iso-calendar.js";
import { floor } from "../../shared/mathematical.js";
import {
  type CalendarSystem,
  type CalendarYear,
  GREGORIAN_YEAR,
  LUNAR_MONTH,
  createMonthLengths,
} from "./calendar-system.js";
import { CHINESE_YEARS, KOREAN_YEARS } from "./lunisolar-tables.js";

const FIRST_YEAR = 1900;
/** The mean solar term that is always in the first month, in the year 0: two terms after the winter solstice. */
const FIRST_TERM = 11008.5 - 2000 * GREGORIAN_YEAR;

function newYearInISO(year: number, daysAfterJanuary1: number): number {
  return isoDateToEpochDays({ year, month: 1, day: 1 }) + daysAfterJanuary1;
}

function publishedYear(year: number, entry: number): CalendarYear {
  const leapMonth = (entry >> 6) & 15;
  const monthLengths = createMonthLengths(leapMonth !== 0, entry >> 10);
  return { firstDay: newYearInISO(year, entry & 63), monthLengths, leapMonth };
}

/** The year from mean months, of which the one with the number 0 begins on `newMoon`, where a published year begins. */
function meanYearAt(year: number, newMoon: number): CalendarYear {
  /** The first day of a month. The new moon of the month 0 is at noon. */
  function firstDayOf(month: number): number {
    return newMoon + floor(month * LUNAR_MONTH + 0.5);
  }
  function termAt(index: number): number {
    return FIRST_TERM + ((year * 12 + index) * GREGORIAN_YEAR) / 12;
  }
  const first = floor((floor(termAt(0)) - newMoon + 0.5) / LUNAR_MONTH);
  const next = floor((floor(termAt(12)) - newMoon + 0.5) / LUNAR_MONTH);
  const monthLengths = createMonthLengths(next - first === 13, 0);
  let leapMonth = 0;
  for (let index = 0; index < monthLengths.length; index++) {
    const end = firstDayOf(first + index + 1);
    monthLengths[index] = end - firstDayOf(first + index);
    if (leapMonth === 0 && end <= termAt(index)) leapMonth = index + 1;
  }
  return { firstDay: firstDayOf(first), monthLengths, leapMonth };
}

/** The calendar with the published years `entries` from 1900 on, and the first day of the year after them. */
function createLunisolarSystem(entries: readonly number[], end: number): CalendarSystem {
  const start = newYearInISO(FIRST_YEAR, entries[0]! & 63);
  function yearAt(year: number): CalendarYear {
    const index = year - FIRST_YEAR;
    if (index >= 0 && index < entries.length) return publishedYear(year, entries[index]!);
    return meanYearAt(year, index < 0 ? start : end);
  }
  return {
    yearAt,
    epoch: FIRST_TERM - 15,
    meanYear: GREGORIAN_YEAR,
    commonYear: 0,
    monthsPerYear: 12,
    meanMonth: LUNAR_MONTH,
    onlyLeapMonth: 0,
  };
}

export const chineseSystem = createLunisolarSystem(CHINESE_YEARS, newYearInISO(2101, 28));
export const koreanSystem = createLunisolarSystem(KOREAN_YEARS, newYearInISO(2051, 41));
