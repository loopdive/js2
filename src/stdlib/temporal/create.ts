// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8527 — the creation of Temporal objects. The types convert into each other in circles, so none of them imports another:
// each finds the constructor that it needs here. A direct read of a later class is refused by the Prepared path (#7842).
import type { Duration } from "./duration.js";
import type { DurationRecord } from "./duration-record.js";
import type { EpochNanoseconds } from "./epoch.js";
import type { Instant } from "./instant.js";
import { createObject, setSlots } from "../shared/intrinsics.js";
import type { ISODate } from "./iso-calendar.js";
import type { PlainDate } from "./plain-date.js";
import type { PlainDateTime } from "./plain-date-time.js";
import type { PlainMonthDay } from "./plain-month-day.js";
import type { PlainTime } from "./plain-time.js";
import type { PlainYearMonth } from "./plain-year-month.js";
import { type ZonedDateTimeSlots, instantSlots, zonedDateTimeSlots } from "./slots.js";
import type { TimeRecord } from "./time-record.js";
import type { ZonedDateTime } from "./zoned-date-time.js";

interface Constructors {
  Duration: typeof Duration;
  Instant: typeof Instant;
  PlainDate: typeof PlainDate;
  PlainDateTime: typeof PlainDateTime;
  PlainMonthDay: typeof PlainMonthDay;
  PlainTime: typeof PlainTime;
  PlainYearMonth: typeof PlainYearMonth;
  ZonedDateTime: typeof ZonedDateTime;
}

/**
 * The intrinsic constructors, %Temporal.Duration% and so on. The module of each type enters its own when the library starts.
 * The fields stand here because the compiler takes longer for an object that gets them later.
 */
export const constructors = {
  Duration: undefined,
  Instant: undefined,
  PlainDate: undefined,
  PlainDateTime: undefined,
  PlainMonthDay: undefined,
  PlainTime: undefined,
  PlainYearMonth: undefined,
  ZonedDateTime: undefined,
} as unknown as Constructors;

/** CreateTemporalDuration. */
export function createTemporalDuration(duration: DurationRecord): Duration {
  return new constructors.Duration(
    duration.years,
    duration.months,
    duration.weeks,
    duration.days,
    duration.hours,
    duration.minutes,
    duration.seconds,
    duration.milliseconds,
    duration.microseconds,
    duration.nanoseconds,
  );
}

/** CreateTemporalInstant for a valid exact time. */
export function createTemporalInstant(epoch: EpochNanoseconds): Instant {
  const object = createObject(constructors.Instant.prototype);
  setSlots(instantSlots, object, epoch);
  return object;
}

/** CreateTemporalDate. */
export function createTemporalDate(isoDate: ISODate, calendar: string): PlainDate {
  return new constructors.PlainDate(isoDate.year, isoDate.month, isoDate.day, calendar);
}

/** CreateTemporalYearMonth. */
export function createTemporalYearMonth(isoDate: ISODate, calendar: string): PlainYearMonth {
  return new constructors.PlainYearMonth(isoDate.year, isoDate.month, calendar, isoDate.day);
}

/** CreateTemporalMonthDay. */
export function createTemporalMonthDay(isoDate: ISODate, calendar: string): PlainMonthDay {
  return new constructors.PlainMonthDay(isoDate.month, isoDate.day, calendar, isoDate.year);
}

/** CreateTemporalTime. */
export function createTemporalTime(time: TimeRecord): PlainTime {
  const { hour, minute, second, millisecond, microsecond, nanosecond } = time;
  return new constructors.PlainTime(hour, minute, second, millisecond, microsecond, nanosecond);
}

/** CreateTemporalDateTime. */
export function createTemporalDateTime(isoDate: ISODate, time: TimeRecord, calendar: string): PlainDateTime {
  const { year, month, day } = isoDate;
  const { hour, minute, second, millisecond, microsecond, nanosecond } = time;
  return new constructors.PlainDateTime(
    year,
    month,
    day,
    hour,
    minute,
    second,
    millisecond,
    microsecond,
    nanosecond,
    calendar,
  );
}

/** CreateTemporalZonedDateTime for a valid exact time. */
export function createTemporalZonedDateTime(slots: ZonedDateTimeSlots): ZonedDateTime {
  const object = createObject(constructors.ZonedDateTime.prototype);
  setSlots(zonedDateTimeSlots, object, slots);
  return object;
}
