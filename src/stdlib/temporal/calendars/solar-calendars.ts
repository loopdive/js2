// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9515 — the calendars that follow the sun, with 12 months or, in Egypt and Ethiopia, 12 months of 30 days and a rest.
import { isLeapYear, isoDateToEpochDays } from "../iso-calendar.js";
import { floor, modulo } from "../../shared/mathematical.js";
import { type CalendarSystem, type CalendarYear, GREGORIAN_YEAR } from "./calendar-system.js";

/** A calendar with the months of iso8601, where the year 0 is the ISO year `isoYear`. */
export function createGregorianSystem(isoYear: number): CalendarSystem {
  function yearAt(year: number): CalendarYear {
    return {
      firstDay: isoDateToEpochDays({ year: year + isoYear, month: 1, day: 1 }),
      monthLengths: [31, isLeapYear(year + isoYear) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31],
      leapMonth: 0,
    };
  }
  const epoch = isoDateToEpochDays({ year: isoYear, month: 1, day: 1 });
  return {
    yearAt,
    epoch,
    meanYear: GREGORIAN_YEAR,
    commonYear: 365,
    monthsPerYear: 12,
    meanMonth: 0,
    onlyLeapMonth: 0,
  };
}

/** A calendar with 12 months of 30 days, and 5 more days, or 6 in every fourth year. The year 1 begins on `firstDay`. */
export function createCopticSystem(firstDay: number): CalendarSystem {
  function yearAt(year: number): CalendarYear {
    return {
      firstDay: firstDay + (year - 1) * 365 + floor(year / 4),
      monthLengths: [30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, modulo(year, 4) === 3 ? 6 : 5],
      leapMonth: 0,
    };
  }
  const epoch = firstDay - 365;
  return { yearAt, epoch, meanYear: 365.25, commonYear: 365, monthsPerYear: 13, meanMonth: 0, onlyLeapMonth: 0 };
}

/** The Indian national calendar: its year 0 is the ISO year 78, and a leap day lengthens the first month. */
function indianYearAt(year: number): CalendarYear {
  const isoYear = year + 78;
  const isLeap = isLeapYear(isoYear);
  return {
    firstDay: isoDateToEpochDays({ year: isoYear, month: 3, day: isLeap ? 21 : 22 }),
    monthLengths: [isLeap ? 31 : 30, 31, 31, 31, 31, 31, 30, 30, 30, 30, 30, 30],
    leapMonth: 0,
  };
}

export const indianSystem: CalendarSystem = {
  yearAt: indianYearAt,
  epoch: isoDateToEpochDays({ year: 78, month: 3, day: 22 }),
  meanYear: GREGORIAN_YEAR,
  commonYear: 365,
  monthsPerYear: 12,
  meanMonth: 0,
  onlyLeapMonth: 0,
};

/** The day before the year 1 of the Persian calendar, 0622-03-22. */
const PERSIAN_EPOCH = -492268;

/**
 * The Persian calendar with 8 leap days in 33 years. For the years 1206 to 1498 that is what the Iranian calendar authority
 * publishes. Beyond them the specification leaves the approximation open.
 */
function persianYearAt(year: number): CalendarYear {
  const leapDays = floor((year * 8 + 21) / 33);
  const isLeap = floor((year * 8 + 29) / 33) > leapDays;
  return {
    firstDay: PERSIAN_EPOCH + (year - 1) * 365 + leapDays,
    monthLengths: [31, 31, 31, 31, 31, 31, 30, 30, 30, 30, 30, isLeap ? 30 : 29],
    leapMonth: 0,
  };
}

export const persianSystem: CalendarSystem = {
  yearAt: persianYearAt,
  epoch: PERSIAN_EPOCH - 365,
  meanYear: 365 + 8 / 33,
  commonYear: 365,
  monthsPerYear: 12,
  meanMonth: 0,
  onlyLeapMonth: 0,
};
