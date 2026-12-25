// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9515 — the calendars of 12 months of the moon: the two tabular ones, and Umm al-Qura.
import { floor, modulo } from "../../shared/mathematical.js";
import { type CalendarSystem, type CalendarYear, LUNAR_MONTH, createMonthLengths } from "./calendar-system.js";
import { UMALQURA_YEARS } from "./umalqura-table.js";

/** The year 1 of islamic-civil begins on 0622-07-19, that of islamic-tbla a day earlier. */
const CIVIL_EPOCH = -492148;
const FIRST_UMALQURA_YEAR = 1300;

/** A year with 11 leap days in 30 years. The year 1 begins on `firstDay`. */
function tabularYear(year: number, firstDay: number): CalendarYear {
  const isLeap = modulo(year * 11 + 14, 30) < 11;
  return {
    firstDay: firstDay + (year - 1) * 354 + floor((year * 11 + 3) / 30),
    monthLengths: [30, 29, 30, 29, 30, 29, 30, 29, 30, 29, 30, isLeap ? 30 : 29],
    leapMonth: 0,
  };
}

function umalquraYearAt(year: number): CalendarYear {
  const civil = tabularYear(year, CIVIL_EPOCH);
  const index = year - FIRST_UMALQURA_YEAR;
  if (index < 0 || index >= UMALQURA_YEARS.length) return civil;
  const entry = UMALQURA_YEARS[index]!;
  return {
    firstDay: civil.firstDay + (entry >> 12) - 1,
    monthLengths: createMonthLengths(false, entry),
    leapMonth: 0,
  };
}

function createIslamicSystem(yearAt: (year: number) => CalendarYear): CalendarSystem {
  return {
    yearAt,
    epoch: CIVIL_EPOCH - 354,
    meanYear: LUNAR_MONTH * 12,
    commonYear: 354,
    monthsPerYear: 12,
    meanMonth: 0,
    onlyLeapMonth: 0,
  };
}

export const islamicCivilSystem = createIslamicSystem((year) => tabularYear(year, CIVIL_EPOCH));
export const islamicTabularSystem = createIslamicSystem((year) => tabularYear(year, CIVIL_EPOCH - 1));
export const islamicUmalquraSystem = createIslamicSystem(umalquraYearAt);
