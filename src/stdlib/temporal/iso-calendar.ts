// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — dates of the ISO 8601 calendar.
import { rangeError } from "../shared/intrinsics.js";
import { abs, floor, min, modulo, sign } from "../shared/mathematical.js";
import type { Overflow } from "./options.js";
import { type TimeRecord, nanosecondsSinceMidnight } from "./time-record.js";

export interface ISODate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

export function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

/** ISODaysInMonth. */
export function isoDaysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/** ISODaysInYear. */
export function isoDaysInYear(year: number): number {
  return isLeapYear(year) ? 366 : 365;
}

/** IsValidISODate. */
export function isValidISODate(date: ISODate): boolean {
  const { year, month, day } = date;
  return month >= 1 && month <= 12 && day >= 1 && day <= isoDaysInMonth(year, month);
}

/** RegulateISODate, for a month and a day of at least 1. */
export function regulateISODate(date: ISODate, overflow: Overflow): ISODate {
  if (overflow === "constrain") {
    const month = min(date.month, 12);
    return { year: date.year, month, day: min(date.day, isoDaysInMonth(date.year, month)) };
  }
  if (!isValidISODate(date)) throw rangeError("date is out of range");
  return date;
}

/** CompareISODate. */
export function compareISODate(one: ISODate, two: ISODate): number {
  return sign(one.year - two.year) || sign(one.month - two.month) || sign(one.day - two.day);
}

/** ISODateToEpochDays. The year is taken to begin in March, so that the leap day is its last day. */
export function isoDateToEpochDays(date: ISODate): number {
  const year = date.month > 2 ? date.year : date.year - 1;
  const month = date.month > 2 ? date.month - 3 : date.month + 9;
  const leapDays = floor(year / 4) - floor(year / 100) + floor(year / 400);
  return year * 365 + leapDays + floor((month * 153 + 2) / 5) + date.day - 719469;
}

/** CheckISODaysRange. */
export function requireISODaysInRange(date: ISODate): void {
  if (abs(isoDateToEpochDays(date)) > 1e8) throw rangeError("date is out of range");
}

/** The days of ISODateTimeWithinLimits: less than a day outside the 10^8 days on each side of the epoch. */
export const EARLIEST_EPOCH_DAY = -100000001;
export const LATEST_EPOCH_DAY = 100000000;

/** ISODateTimeWithinLimits. */
export function isoDateTimeWithinLimits(date: ISODate, time: TimeRecord): boolean {
  if (!isoDateWithinLimits(date)) return false;
  return isoDateToEpochDays(date) > EARLIEST_EPOCH_DAY || nanosecondsSinceMidnight(time) > 0;
}

/** ISODateWithinLimits. */
export function isoDateWithinLimits(date: ISODate): boolean {
  const days = isoDateToEpochDays(date);
  return days >= EARLIEST_EPOCH_DAY && days <= LATEST_EPOCH_DAY;
}

export function requireISODateWithinLimits(date: ISODate): ISODate {
  if (!isoDateWithinLimits(date)) throw rangeError("date is out of range");
  return date;
}

/** ISOYearMonthWithinLimits: from April of the year -271821 to September of 275760, both whole. */
export function isoYearMonthWithinLimits(date: ISODate): boolean {
  const months = date.year * 12 + date.month;
  return months >= -271821 * 12 + 4 && months <= 275760 * 12 + 9;
}

/**
 * The ISO date of a day counted from the epoch, the inverse of ISODateToEpochDays. The year begins in March here too. This is
 * `civil_from_days` from "chrono-Compatible Low-Level Date Algorithms" by Howard Hinnant.
 */
export function epochDaysToISODate(epochDays: number): ISODate {
  const days = epochDays + 719468;
  const era = floor(days / 146097);
  const dayOfEra = days - era * 146097;
  const yearOfEra = floor(
    (dayOfEra - floor(dayOfEra / 1460) + floor(dayOfEra / 36524) - floor(dayOfEra / 146096)) / 365,
  );
  const dayOfYear = dayOfEra - (yearOfEra * 365 + floor(yearOfEra / 4) - floor(yearOfEra / 100));
  const month = floor((dayOfYear * 5 + 2) / 153);
  const year = era * 400 + yearOfEra;
  return {
    year: month < 10 ? year : year + 1,
    month: month < 10 ? month + 3 : month - 9,
    day: dayOfYear - floor((month * 153 + 2) / 5) + 1,
  };
}

/** AddDaysToISODate. */
export function addDaysToISODate(date: ISODate, days: number): ISODate {
  return epochDaysToISODate(isoDateToEpochDays(date) + days);
}

/** ISODayOfWeek: Monday is 1. The epoch was a Thursday. */
export function isoDayOfWeek(date: ISODate): number {
  return modulo(isoDateToEpochDays(date) + 3, 7) + 1;
}

/** ISODayOfYear. */
export function isoDayOfYear(date: ISODate): number {
  return isoDateToEpochDays(date) - isoDateToEpochDays({ year: date.year, month: 1, day: 1 }) + 1;
}

/** ISOWeekOfYear: a week belongs to the year of its Thursday. */
export function isoWeekOfYear(date: ISODate): { readonly week: number; readonly year: number } {
  const thursday = addDaysToISODate(date, 4 - isoDayOfWeek(date));
  return { week: floor((isoDayOfYear(thursday) - 1) / 7) + 1, year: thursday.year };
}
