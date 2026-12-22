// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — dates of the ISO 8601 calendar.
import { floor } from "./mathematical.js";
import { type TimeRecord, nanosecondsSinceMidnight } from "./time-record.js";

export interface ISODate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

/** ISODaysInMonth. */
function isoDaysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/** IsValidISODate. */
export function isValidISODate(date: ISODate): boolean {
  const { year, month, day } = date;
  return month >= 1 && month <= 12 && day >= 1 && day <= isoDaysInMonth(year, month);
}

/** ISODateToEpochDays. The year is taken to begin in March, so that the leap day is its last day. */
function isoDateToEpochDays(date: ISODate): number {
  const year = date.month > 2 ? date.year : date.year - 1;
  const month = date.month > 2 ? date.month - 3 : date.month + 9;
  const leapDays = floor(year / 4) - floor(year / 100) + floor(year / 400);
  return year * 365 + leapDays + floor((month * 153 + 2) / 5) + date.day - 719469;
}

/** ISODateTimeWithinLimits: less than a day outside the 10^8 days on each side of the epoch. */
export function isoDateTimeWithinLimits(date: ISODate, time: TimeRecord): boolean {
  const days = isoDateToEpochDays(date);
  return days >= -100000001 && days <= 100000000 && (days > -100000001 || nanosecondsSinceMidnight(time) > 0);
}
