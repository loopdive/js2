// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — Temporal.Duration as far as Temporal.PlainTime takes and returns it: the constructor, `from` and the
// component getters. The other methods come with the Duration step of #8341.
import { isObject, toIntegerIfIntegral } from "./abstract-ops.js";
import { parseTemporalDurationString } from "./duration-parse.js";
import { type DurationRecord, isValidDuration, toDurationRecord } from "./duration-record.js";
import { truncate } from "./mathematical.js";
import { durationSlots } from "./slots.js";
import type { TimeDuration } from "./time-duration.js";
import type { TimeUnit } from "./units.js";

/** RequireInternalSlot(value, [[InitializedTemporalDuration]]). */
function requireDuration(value: object): DurationRecord {
  const duration = durationSlots.get(value);
  if (duration === undefined) throw new TypeError("receiver is not a Temporal.Duration");
  return duration;
}

/** ToTemporalDuration, up to the creation of the object. The result is a valid duration. */
export function toTemporalDurationRecord(item: unknown): DurationRecord {
  let duration: DurationRecord;
  if (isObject(item)) {
    const slots = durationSlots.get(item);
    if (slots !== undefined) return slots;
    duration = toDurationRecord(item);
  } else {
    if (typeof item !== "string") throw new TypeError("expected a duration, an object or a string");
    duration = parseTemporalDurationString(item);
  }
  if (!isValidDuration(duration)) throw new RangeError("duration is out of range or has mixed signs");
  return duration;
}

export class Duration {
  constructor(
    years: unknown = 0,
    months: unknown = 0,
    weeks: unknown = 0,
    days: unknown = 0,
    hours: unknown = 0,
    minutes: unknown = 0,
    seconds: unknown = 0,
    milliseconds: unknown = 0,
    microseconds: unknown = 0,
    nanoseconds: unknown = 0,
  ) {
    const duration = {
      years: toIntegerIfIntegral(years),
      months: toIntegerIfIntegral(months),
      weeks: toIntegerIfIntegral(weeks),
      days: toIntegerIfIntegral(days),
      hours: toIntegerIfIntegral(hours),
      minutes: toIntegerIfIntegral(minutes),
      seconds: toIntegerIfIntegral(seconds),
      milliseconds: toIntegerIfIntegral(milliseconds),
      microseconds: toIntegerIfIntegral(microseconds),
      nanoseconds: toIntegerIfIntegral(nanoseconds),
    };
    if (!isValidDuration(duration)) throw new RangeError("duration is out of range or has mixed signs");
    durationSlots.set(this, duration);
  }

  static from(item: unknown): Duration {
    const duration = toTemporalDurationRecord(item);
    return new Duration(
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

  get years(): number {
    return requireDuration(this).years;
  }

  get months(): number {
    return requireDuration(this).months;
  }

  get weeks(): number {
    return requireDuration(this).weeks;
  }

  get days(): number {
    return requireDuration(this).days;
  }

  get hours(): number {
    return requireDuration(this).hours;
  }

  get minutes(): number {
    return requireDuration(this).minutes;
  }

  get seconds(): number {
    return requireDuration(this).seconds;
  }

  get milliseconds(): number {
    return requireDuration(this).milliseconds;
  }

  get microseconds(): number {
    return requireDuration(this).microseconds;
  }

  get nanoseconds(): number {
    return requireDuration(this).nanoseconds;
  }
}

/**
 * TemporalDurationFromInternal without a date part, for a result whose every component is a safe integer: the difference
 * of two times of day always is. An arrow function: the Prepared path refuses a hoisted one (#7842).
 */
export const temporalDurationFromTimeDuration = (duration: TimeDuration, largestUnit: TimeUnit): Duration => {
  const { seconds, nanoseconds: fraction } = duration;
  const milliseconds = truncate(fraction / 1e6);
  const microseconds = truncate(fraction / 1e3);
  const nanosecond = fraction % 1e3;
  const microsecond = microseconds % 1e3;
  if (largestUnit === "hour") {
    const hours = truncate(seconds / 3600);
    const minutes = truncate(seconds / 60) % 60;
    return new Duration(0, 0, 0, 0, hours, minutes, seconds % 60, milliseconds, microsecond, nanosecond);
  }
  if (largestUnit === "minute") {
    const minutes = truncate(seconds / 60);
    return new Duration(0, 0, 0, 0, 0, minutes, seconds % 60, milliseconds, microsecond, nanosecond);
  }
  if (largestUnit === "second") {
    return new Duration(0, 0, 0, 0, 0, 0, seconds, milliseconds, microsecond, nanosecond);
  }
  if (largestUnit === "millisecond") {
    return new Duration(0, 0, 0, 0, 0, 0, 0, seconds * 1e3 + milliseconds, microsecond, nanosecond);
  }
  if (largestUnit === "microsecond") {
    return new Duration(0, 0, 0, 0, 0, 0, 0, 0, seconds * 1e6 + microseconds, nanosecond);
  }
  return new Duration(0, 0, 0, 0, 0, 0, 0, 0, 0, seconds * 1e9 + fraction);
};
