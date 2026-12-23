// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8845) `Date.UTC`'s MakeDay, MakeTime, MakeDate and TimeClip (ECMA-262 §21.4.1), compiled by the compiler itself. */
import { F64, I32, type LibraryFunction } from "../library-function.js";

/**
 * `Math.floor(x / n)` for an integral `x` below 2^51, without the slow division: `(x + 0.5) / n` stays at least
 * `0.5 / n` from any integer, which is more than the product's rounding error.
 */
const over = (x: string, n: number): string => `Math.floor((${x} + 0.5) * ${1 / n})`;

/**
 * The day number of the first day of `month` (1 to 12), by Neri and Schneider ("Euclidean affine functions and their
 * application to calendar algorithms", 2023): the year begins in March, so that a leap day ends it.
 */
const DAYS_FROM_CIVIL: LibraryFunction = {
  name: "Date_daysFromCivil",
  params: [F64, F64],
  callees: [],
  source: `
export function Date_daysFromCivil(year: number, month: number): number {
  const y: number = month <= 2 ? year - 1 : year;
  const m: number = month <= 2 ? month + 12 : month;
  const century: number = ${over("y", 100)};
  const leapDays: number = Math.floor(y / 4) - century + Math.floor(century / 4);
  return 365 * y + leapDays + Math.floor((979 * m - 2919) / 32) - 719468;
}
`,
};

const SPAN_MONTHS = 12 * 2 ** 20;

/**
 * The clipped time of seven coerced values. `mapsShortYear`: the years 0 to 99 count from 1900 (MakeFullYear), as in
 * `Date.UTC` and Annex B's `setYear` but in no other setter.
 *
 * It rounds only where the specification's Number arithmetic does. The month within the year is exact: a month may pass
 * 2^53, so its years are taken in spans (whose count need not be the exact floor) and then singly. So is the day
 * number, which stays below 2^53 for a year up to 2^44.
 */
export const DATE_UTC: LibraryFunction = {
  name: "Date_utc",
  params: [F64, F64, F64, F64, F64, F64, F64, I32],
  callees: [DAYS_FROM_CIVIL],
  source: `
export function Date_utc(
  year: number, month: number, day: number, hours: number, minutes: number, seconds: number, ms: number,
  mapsShortYear: boolean
): number {
  // x - x is 0, or NaN where x is NaN or infinite.
  const nanUnlessFinite: number =
    (year - year) + (month - month) + (day - day) + (hours - hours) + (minutes - minutes) + (seconds - seconds) +
    (ms - ms);
  if (nanUnlessFinite !== 0 || Math.abs(month) >= ${2 ** 63}) return 0 / 0;
  let y: number = Math.trunc(year);
  if (mapsShortYear && y >= 0 && y <= 99) y = y + 1900;
  let m: number = Math.trunc(month);
  const spans: number = Math.floor(m * ${1 / SPAN_MONTHS});
  m = m - spans * ${SPAN_MONTHS};
  const years: number = ${over("m", 12)};
  y = y + (spans * ${SPAN_MONTHS / 12} + years);
  if (Math.abs(y) > ${2 ** 44}) return 0 / 0;
  const date: number = Date_daysFromCivil(y, m - years * 12 + 1) + Math.trunc(day) - 1;
  const time: number =
    Math.trunc(hours) * 3600000 + Math.trunc(minutes) * 60000 + Math.trunc(seconds) * 1000 + Math.trunc(ms);
  const clipped: number = date * 86400000 + time;
  return Math.abs(clipped) <= 8.64e15 ? clipped + 0 : 0 / 0;
}
`,
};
