// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8527 — a date with a time of day, without calendar and time zone.
import { type ISODate, addDaysToISODate } from "./iso-calendar.js";
import { floor } from "./mathematical.js";
import type { RoundingMode } from "./rounding.js";
import { type TimeRecord, balanceTime, roundNanosecondsOfDay } from "./time-record.js";
import { NANOSECONDS_PER_DAY, type TimeUnit } from "./units.js";

export interface ISODateTime {
  readonly isoDate: ISODate;
  readonly time: TimeRecord;
}

/** RoundISODateTime: a time that is rounded up to midnight belongs to the next day. */
export function roundISODateTime(
  isoDate: ISODate,
  time: TimeRecord,
  increment: number,
  unit: TimeUnit | "day",
  roundingMode: RoundingMode,
): ISODateTime {
  const nanoseconds = roundNanosecondsOfDay(time, increment, unit, roundingMode);
  const days = floor(nanoseconds / NANOSECONDS_PER_DAY);
  return { isoDate: addDaysToISODate(isoDate, days), time: balanceTime(nanoseconds) };
}
