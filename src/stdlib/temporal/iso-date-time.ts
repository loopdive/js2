// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8527 — a date with a time of day, and the operations on it.
import { calendarDateAdd } from "./calendar-date.js";
import { type DurationRecord, createDateDuration } from "./duration-record.js";
import { getSlots, rangeError } from "../shared/intrinsics.js";
import { type ISODate, addDaysToISODate, compareISODate, isoDateTimeWithinLimits } from "./iso-calendar.js";
import { floor, truncate } from "../shared/mathematical.js";
import type { Overflow } from "./options.js";
import type { RoundingMode } from "./rounding.js";
import { type PlainDateTimeSlots, plainDateSlots, plainDateTimeSlots, zonedDateTimeSlots } from "./slots.js";
import { timeDurationWith24HourDays } from "./time-duration.js";
import {
  MIDNIGHT,
  type TimeRecord,
  addToNanosecondsOfDay,
  balanceTime,
  compareTimeRecord,
  roundNanosecondsOfDay,
} from "./time-record.js";
import { getISODateTimeFor } from "./time-zone.js";
import { NANOSECONDS_PER_DAY, SECONDS_PER_DAY, type TimeUnit } from "./units.js";

export interface ISODateTime {
  readonly isoDate: ISODate;
  readonly time: TimeRecord;
}

/** The slots of an object of a type that has a date, or undefined for any other object. A date alone means its midnight. */
export function getDateTimeSlots(item: object): PlainDateTimeSlots | undefined {
  const zoned = getSlots(zonedDateTimeSlots, item);
  if (zoned !== undefined) {
    const { isoDate, time } = getISODateTimeFor(zoned.timeZone, zoned.epochNanoseconds);
    return { isoDate, time, calendar: zoned.calendar };
  }
  const date = getSlots(plainDateSlots, item);
  if (date !== undefined) return { isoDate: date.isoDate, time: MIDNIGHT, calendar: date.calendar };
  return getSlots(plainDateTimeSlots, item);
}

/** CompareISODateTime. */
export function compareISODateTime(one: ISODateTime, two: ISODateTime): number {
  return compareISODate(one.isoDate, two.isoDate) || compareTimeRecord(one.time, two.time);
}

/** `dateTime`, or the RangeError where ISODateTimeWithinLimits is false. */
export function requireISODateTimeWithinLimits<T extends ISODateTime>(dateTime: T): T {
  const { isoDate, time } = dateTime;
  if (!isoDateTimeWithinLimits(isoDate, time)) throw rangeError("date and time are out of range");
  return dateTime;
}

/** The date and time `duration` after `start`. Days have 24 hours, and those that the time makes count with the days. */
export function addDurationToISODateTime(
  start: PlainDateTimeSlots,
  duration: DurationRecord,
  overflow: Overflow,
): PlainDateTimeSlots {
  const { calendar } = start;
  const timeDuration = timeDurationWith24HourDays(duration);
  const nanoseconds = addToNanosecondsOfDay(start.time, timeDuration);
  const days = truncate(timeDuration.seconds / SECONDS_PER_DAY) + floor(nanoseconds / NANOSECONDS_PER_DAY);
  const dateDuration = createDateDuration(duration.years, duration.months, duration.weeks, days);
  const isoDate = calendarDateAdd(calendar, start.isoDate, dateDuration, overflow);
  return { isoDate, time: balanceTime(nanoseconds), calendar };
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
