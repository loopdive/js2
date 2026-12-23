// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8845, #8852) The calendar of Date (ECMA-262 §21.4.1), compiled by the compiler itself: `Date.UTC`'s MakeDay,
 * MakeTime, MakeDate and TimeClip, and the fields of a time value.
 */
import { DATE_COMPONENTS, type DateComponent } from "../../shared/contracts/date-components.js";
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

const at = (component: DateComponent): number => DATE_COMPONENTS.indexOf(component);

/** Eras of 400 years that make the day number of every time value positive, and four times it still an int32. */
const ERAS = 680;
const DAYS_PER_ERA = 146097;

/** The `field` for which {@link CIVIL_FIELD} answers the whole date, `year * 10000 + month * 100 + date` from month 1. */
export const PACKED_CIVIL = DATE_COMPONENTS.length;

/**
 * The year, month or date (`field`, its position in `DATE_COMPONENTS`) of a day number of a time value, by Neri and
 * Schneider: the year begins in March, so its days from 306 on are the next year's January and February.
 */
export const CIVIL_FIELD: LibraryFunction = {
  name: "Date_civilField",
  params: [F64, F64],
  callees: [],
  source: `
export function Date_civilField(days: number, field: number): number {
  const n: number = (4 * (days | 0) + ${4 * (719468 + ERAS * DAYS_PER_ERA) + 3}) | 0;
  const century: number = (n / ${DAYS_PER_ERA}) | 0;
  const k: number = (n - century * ${DAYS_PER_ERA}) | 3;
  const yearOfCentury: number = (k / 1461) | 0;
  const dayOfYear: number = (k - yearOfCentury * 1461) >> 2;
  const wraps: boolean = dayOfYear >= 306;
  const year: number = 100 * century + yearOfCentury - ${400 * ERAS} + (wraps ? 1 : 0);
  if (field === ${at("year")}) return year;
  const f: number = (2141 * dayOfYear + 197913) | 0;
  const marchBased: number = f >> 16;
  const month: number = wraps ? marchBased - 13 : marchBased - 1;
  if (field === ${at("month")}) return month;
  const date: number = (((f & 65535) / 2141) | 0) + 1;
  return field === ${at("date")} ? date : year * 10000 + (month + 1) * 100 + date;
}
`,
};

/**
 * One field of a time value (ECMA-262 §21.4.1.3 to 14) by its position in `DATE_COMPONENTS`, NaN for an invalid time.
 * Local time is UTC, as for every native Date: no realm holds a time-zone capability.
 */
export const DATE_COMPONENT: LibraryFunction = {
  name: "Date_component",
  params: [F64, I32],
  callees: [CIVIL_FIELD],
  source: `
export function Date_component(time: number, component): number {
  if (time !== time) return time;
  const days: number = Math.floor(time / 86400000);
  const ms: number = time - days * 86400000;
  switch (component) {
    case ${at("year")}: return Date_civilField(days, ${at("year")});
    case ${at("month")}: return Date_civilField(days, ${at("month")});
    case ${at("date")}: return Date_civilField(days, ${at("date")});
    case ${at("hours")}: return ${over("ms", 3600000)};
    case ${at("minutes")}: {
      const minutes: number = ${over("ms", 60000)};
      return minutes - ${over("minutes", 60)} * 60;
    }
    case ${at("seconds")}: {
      const seconds: number = ${over("ms", 1000)};
      return seconds - ${over("seconds", 60)} * 60;
    }
    case ${at("milliseconds")}: return ms - ${over("ms", 1000)} * 1000;
    case ${at("day")}: {
      const fromSunday: number = days + 4;
      return fromSunday - ${over("fromSunday", 7)} * 7;
    }
    default: return 0;
  }
}
`,
};
