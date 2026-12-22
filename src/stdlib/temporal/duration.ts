// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — Temporal.Duration as far as Temporal.PlainTime takes and returns it: the constructor, `from` and the
// component getters. The other methods come with the Duration step of #8341.
import { isObject, toIntegerIfIntegral } from "./abstract-ops.js";
import { parseTemporalDurationString } from "./duration-parse.js";
import { type DurationRecord, isValidDuration, toDurationRecord } from "./duration-record.js";
import { durationSlots } from "./slots.js";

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

/** CreateTemporalDuration. `newTarget` is a parameter because the Prepared path refuses a hoisted read of a class (#7842). */
export function createTemporalDuration(newTarget: typeof Duration, duration: DurationRecord): Duration {
  return new newTarget(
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
    return createTemporalDuration(Duration, toTemporalDurationRecord(item));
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
