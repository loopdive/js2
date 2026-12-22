// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — Temporal.PlainTime.
import {
  isObject,
  isPartialTemporalObject,
  type PropertyBag,
  readField,
  toIntegerWithTruncation,
  valueOr,
} from "./abstract-ops.js";
import { Duration, createTemporalDuration, toTemporalDurationRecord } from "./duration.js";
import { balanceTimeDifference } from "./duration-balance.js";
import { AUTO_PRECISION, timeRecordToString } from "./iso-format.js";
import { parseTemporalTimeString } from "./iso-parse.js";
import {
  getOptionsObject,
  getRoundingModeOption,
  getTemporalFractionalSecondDigitsOption,
  getTemporalOverflowOption,
  getTemporalUnitValuedOption,
  getTimeRoundSettings,
  resolveSecondsStringPrecision,
  validateTemporalRoundingIncrement,
} from "./options.js";
import { plainDateTimeSlots, plainTimeSlots, zonedDateTimeSlots } from "./slots.js";
import { negateTimeDuration, timeDurationFromComponents } from "./time-duration.js";
import {
  type TimeRecord,
  addTime,
  compareTimeRecord,
  differenceTime,
  isValidTime,
  regulateTime,
  roundTime,
} from "./time-record.js";
import { getISODateTimeFor } from "./time-zone.js";
import { maximumTemporalDurationRoundingIncrement } from "./units.js";

/** RequireInternalSlot(value, [[InitializedTemporalTime]]), answering the slot [[Time]]. */
function requirePlainTime(value: object): TimeRecord {
  const time = plainTimeSlots.get(value);
  if (time === undefined) throw new TypeError("receiver is not a Temporal.PlainTime");
  return time;
}

/** The slot [[Time]] of a type that has a time of day, or undefined for any other object. */
function getTimeSlot(item: object): TimeRecord | undefined {
  const dateTime = plainDateTimeSlots.get(item);
  if (dateTime !== undefined) return dateTime.time;
  const zoned = zonedDateTimeSlots.get(item);
  if (zoned !== undefined) return getISODateTimeFor(zoned.timeZone, zoned.epochNanoseconds).time;
  return plainTimeSlots.get(item);
}

const MIDNIGHT: TimeRecord = { hour: 0, minute: 0, second: 0, millisecond: 0, microsecond: 0, nanosecond: 0 };

/** ToTemporalTimeRecord. `absent` gives the fields that `bag` does not have: midnight for a complete record. */
function toTemporalTimeRecord(bag: PropertyBag, absent: TimeRecord): TimeRecord {
  const hour = readField(bag, "hour", toIntegerWithTruncation);
  const microsecond = readField(bag, "microsecond", toIntegerWithTruncation);
  const millisecond = readField(bag, "millisecond", toIntegerWithTruncation);
  const minute = readField(bag, "minute", toIntegerWithTruncation);
  const nanosecond = readField(bag, "nanosecond", toIntegerWithTruncation);
  const second = readField(bag, "second", toIntegerWithTruncation);
  if ([hour, minute, second, millisecond, microsecond, nanosecond].every((field) => field === undefined)) {
    throw new TypeError("expected an object with at least one time property");
  }
  return {
    hour: valueOr(hour, absent.hour),
    minute: valueOr(minute, absent.minute),
    second: valueOr(second, absent.second),
    millisecond: valueOr(millisecond, absent.millisecond),
    microsecond: valueOr(microsecond, absent.microsecond),
    nanosecond: valueOr(nanosecond, absent.nanosecond),
  };
}

/** ToTemporalTime, up to the creation of the object. The options are read even where no overflow is possible. */
function toTemporalTime(item: unknown, options: unknown): TimeRecord {
  if (!isObject(item)) {
    if (typeof item !== "string") throw new TypeError("expected a time, an object or a string");
    const parsed = parseTemporalTimeString(item);
    getTemporalOverflowOption(getOptionsObject(options));
    return parsed;
  }
  const slot = getTimeSlot(item);
  if (slot !== undefined) {
    getTemporalOverflowOption(getOptionsObject(options));
    return slot;
  }
  const time = toTemporalTimeRecord(item, MIDNIGHT);
  return regulateTime(time, getTemporalOverflowOption(getOptionsObject(options)));
}

/** CreateTemporalTime. `newTarget` is a parameter because the Prepared path refuses a hoisted read of a class (#7842). */
function createTemporalTime(newTarget: typeof PlainTime, time: TimeRecord): PlainTime {
  return new newTarget(time.hour, time.minute, time.second, time.millisecond, time.microsecond, time.nanosecond);
}

export class PlainTime {
  constructor(
    hour: unknown = 0,
    minute: unknown = 0,
    second: unknown = 0,
    millisecond: unknown = 0,
    microsecond: unknown = 0,
    nanosecond: unknown = 0,
  ) {
    const time = {
      hour: toIntegerWithTruncation(hour),
      minute: toIntegerWithTruncation(minute),
      second: toIntegerWithTruncation(second),
      millisecond: toIntegerWithTruncation(millisecond),
      microsecond: toIntegerWithTruncation(microsecond),
      nanosecond: toIntegerWithTruncation(nanosecond),
    };
    if (!isValidTime(time)) throw new RangeError("time is out of range");
    plainTimeSlots.set(this, time);
  }

  static from(item: unknown, options: unknown = undefined): PlainTime {
    return createTemporalTime(PlainTime, toTemporalTime(item, options));
  }

  static compare(one: unknown, two: unknown): number {
    const oneTime = toTemporalTime(one, undefined);
    return compareTimeRecord(oneTime, toTemporalTime(two, undefined));
  }

  get hour(): number {
    return requirePlainTime(this).hour;
  }

  get minute(): number {
    return requirePlainTime(this).minute;
  }

  get second(): number {
    return requirePlainTime(this).second;
  }

  get millisecond(): number {
    return requirePlainTime(this).millisecond;
  }

  get microsecond(): number {
    return requirePlainTime(this).microsecond;
  }

  get nanosecond(): number {
    return requirePlainTime(this).nanosecond;
  }

  add(temporalDurationLike: unknown): PlainTime {
    const time = requirePlainTime(this);
    const duration = timeDurationFromComponents(toTemporalDurationRecord(temporalDurationLike));
    return createTemporalTime(PlainTime, addTime(time, duration));
  }

  subtract(temporalDurationLike: unknown): PlainTime {
    const time = requirePlainTime(this);
    const duration = timeDurationFromComponents(toTemporalDurationRecord(temporalDurationLike));
    return createTemporalTime(PlainTime, addTime(time, negateTimeDuration(duration)));
  }

  with(temporalTimeLike: unknown, options: unknown = undefined): PlainTime {
    const time = requirePlainTime(this);
    if (!isPartialTemporalObject(temporalTimeLike)) {
      throw new TypeError("expected an object with time properties and neither calendar nor timeZone");
    }
    const merged = toTemporalTimeRecord(temporalTimeLike, time);
    const overflow = getTemporalOverflowOption(getOptionsObject(options));
    return createTemporalTime(PlainTime, regulateTime(merged, overflow));
  }

  until(other: unknown, options: unknown = undefined): Duration {
    const time = requirePlainTime(this);
    const difference = differenceTime(time, toTemporalTime(other, undefined));
    return createTemporalDuration(Duration, balanceTimeDifference("until", difference, options, "hour"));
  }

  since(other: unknown, options: unknown = undefined): Duration {
    const time = requirePlainTime(this);
    const difference = differenceTime(time, toTemporalTime(other, undefined));
    return createTemporalDuration(Duration, balanceTimeDifference("since", difference, options, "hour"));
  }

  round(roundTo: unknown): PlainTime {
    const time = requirePlainTime(this);
    const { smallestUnit, roundingMode, roundingIncrement } = getTimeRoundSettings(roundTo);
    validateTemporalRoundingIncrement(roundingIncrement, maximumTemporalDurationRoundingIncrement(smallestUnit), false);
    return createTemporalTime(PlainTime, roundTime(time, roundingIncrement, smallestUnit, roundingMode));
  }

  equals(other: unknown): boolean {
    const time = requirePlainTime(this);
    return compareTimeRecord(time, toTemporalTime(other, undefined)) === 0;
  }

  toString(options: unknown = undefined): string {
    const time = requirePlainTime(this);
    const resolved = getOptionsObject(options);
    const digits = getTemporalFractionalSecondDigitsOption(resolved);
    const roundingMode = getRoundingModeOption(resolved, "trunc");
    const smallestOption = getTemporalUnitValuedOption(resolved, "smallestUnit");
    const { precision, unit, increment } = resolveSecondsStringPrecision(smallestOption, digits);
    return timeRecordToString(roundTime(time, increment, unit, roundingMode), precision);
  }

  toLocaleString(): string {
    return timeRecordToString(requirePlainTime(this), AUTO_PRECISION);
  }

  toJSON(): string {
    return timeRecordToString(requirePlainTime(this), AUTO_PRECISION);
  }

  valueOf(): never {
    throw new TypeError("use compare() or equals() to compare Temporal.PlainTime");
  }
}
