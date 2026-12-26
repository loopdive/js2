// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9515 — the eras of each calendar, from the table "Eras" of the proposal Intl era and monthCode.
import type { CalendarDay } from "./calendar-system.js";

interface Era {
  readonly name: string;
  readonly alias: string;
  /** The first date of the era in its calendar, as `year * 10000 + month * 100 + day`. */
  readonly start: number;
  /** The arithmetic year that is the year 1 of the era. */
  readonly yearOne: number;
  /** 1, or -1 for an era that counts backwards. */
  readonly direction: number;
}

/** The eras of a calendar, the latest first. */
export type Eras = readonly Era[];

/** The start of an era that no date comes before, and of one that begins with the year 1. */
const ALWAYS = -Infinity;
const YEAR_ONE = 10000;

function createEra(name: string, start: number, yearOne = 1, alias = ""): Era {
  return { name, alias, start, yearOne, direction: 1 };
}

/** The era before the year 1, which counts backwards from the year 0. */
function createEraBefore(name: string, alias = ""): Era {
  return { name, alias, start: ALWAYS, yearOne: 0, direction: -1 };
}

const COMMON_ERA = createEra("ce", YEAR_ONE, 1, "ad");
const BEFORE_COMMON_ERA = createEraBefore("bce", "bc");

export const BUDDHIST_ERAS: Eras = [createEra("be", ALWAYS)];
export const COPTIC_ERAS: Eras = [createEra("am", ALWAYS)];
export const ETHIOAA_ERAS: Eras = [createEra("aa", ALWAYS)];
export const ETHIOPIC_ERAS: Eras = [createEra("am", YEAR_ONE), createEra("aa", ALWAYS, -5499)];
export const GREGORIAN_ERAS: Eras = [COMMON_ERA, BEFORE_COMMON_ERA];
export const HEBREW_ERAS: Eras = COPTIC_ERAS;
export const INDIAN_ERAS: Eras = [createEra("shaka", ALWAYS)];
export const ISLAMIC_ERAS: Eras = [createEra("ah", YEAR_ONE), createEraBefore("bh")];
/** The Meiji era counts from 1868, but is used from 1873 on, when Japan took over the Gregorian calendar. */
export const JAPANESE_ERAS: Eras = [
  createEra("reiwa", 20190501, 2019),
  createEra("heisei", 19890108, 1989),
  createEra("showa", 19261225, 1926),
  createEra("taisho", 19120730, 1912),
  createEra("meiji", 18730101, 1868),
  COMMON_ERA,
  BEFORE_COMMON_ERA,
];
export const PERSIAN_ERAS: Eras = [createEra("ap", ALWAYS)];
export const ROC_ERAS: Eras = [createEra("roc", YEAR_ONE), createEraBefore("broc")];
export const NO_ERAS: Eras = [];

/** The era of a date, or undefined in a calendar without eras. */
export function findEraOfDate(eras: Eras, date: CalendarDay): Era | undefined {
  const position = date.year * 10000 + date.month * 100 + date.day;
  for (let index = 0; index < eras.length; index++) {
    if (position >= eras[index]!.start) return eras[index];
  }
  return undefined;
}

/** The era with a name or an alias. */
export function findEraByName(eras: Eras, name: string): Era | undefined {
  for (let index = 0; index < eras.length; index++) {
    const candidate = eras[index]!;
    if (candidate.name === name || (candidate.alias !== "" && candidate.alias === name)) return candidate;
  }
  return undefined;
}

/** CalendarDateArithmeticYearForEraYear. */
export function toArithmeticYear(era: Era, eraYear: number): number {
  return era.yearOne + (eraYear - 1) * era.direction;
}

/** The inverse of CalendarDateArithmeticYearForEraYear. */
export function toEraYear(era: Era, year: number): number {
  return (year - era.yearOne) * era.direction + 1;
}
