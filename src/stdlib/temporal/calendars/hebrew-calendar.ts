// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9515 — the Hebrew calendar, by the rules of its molad: the mean new moon of Tishri, and the days on which a year must
// not begin.
import { floor, modulo } from "../../shared/mathematical.js";
import { createMonthCode } from "../month-code.js";
import type { CalendarSystem, CalendarYear } from "./calendar-system.js";

/** A day has 24 hours of 1080 parts. */
const PARTS_PER_DAY = 25920;
/** A month from one mean new moon to the next has 29 days and these parts. */
const PARTS_PER_MONTH = 13753;
/** The day before the first molad, so that the year 1 begins on -3760-09-07. */
const HEBREW_EPOCH = -2092590;

/** The days from the epoch to the molad of Tishri, moved by a day where the year would begin on a forbidden weekday. */
function elapsedDays(year: number): number {
  const months = floor((year * 235 - 234) / 19);
  const parts = 12084 + months * PARTS_PER_MONTH;
  const day = months * 29 + floor(parts / PARTS_PER_DAY);
  return modulo((day + 1) * 3, 7) < 3 ? day + 1 : day;
}

/** The first day of a year. It moves on where this year or the last would get a length that no year may have. */
function firstDayOfYear(year: number): number {
  const day = elapsedDays(year);
  if (elapsedDays(year + 1) - day === 356) return HEBREW_EPOCH + day + 2;
  return HEBREW_EPOCH + (day - elapsedDays(year - 1) === 382 ? day + 1 : day);
}

function hebrewYearAt(year: number): CalendarYear {
  const firstDay = firstDayOfYear(year);
  // 353, 354 or 355 days, and 30 more in a leap year.
  const days = firstDayOfYear(year + 1) - firstDay;
  const isLeap = days > 355;
  const extraDays = days % 10;
  const heshvan = extraDays === 5 ? 30 : 29;
  const kislev = extraDays === 3 ? 29 : 30;
  const monthLengths = isLeap
    ? [30, heshvan, kislev, 29, 30, 30, 29, 30, 29, 30, 29, 30, 29]
    : [30, heshvan, kislev, 29, 30, 29, 30, 29, 30, 29, 30, 29];
  return { firstDay, monthLengths, leapMonth: isLeap ? 6 : 0 };
}

export const hebrewSystem: CalendarSystem = {
  yearAt: hebrewYearAt,
  epoch: HEBREW_EPOCH - 365,
  meanYear: 365.2468222,
  commonYear: 0,
  monthsPerYear: 12,
  meanMonth: 29 + PARTS_PER_MONTH / PARTS_PER_DAY,
  onlyLeapMonth: createMonthCode(5, true),
};
