// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — Temporal.PlainTime.
import {
  isObject,
  isPartialTemporalObject,
  type PropertyBag,
  toIntegerWithTruncation,
  valueOr,
} from "./abstract-ops.js";
import { type Duration, temporalDurationFromTimeDuration, toTemporalDurationRecord } from "./duration.js";
import { AUTO_PRECISION, timeRecordToString, toSecondsStringPrecisionRecord } from "./iso-format.js";
import { parseTemporalTimeString } from "./iso-parse.js";
import {
  getOptionsObject,
  getRoundToOptions,
  getRoundingIncrementOption,
  getRoundingModeOption,
  getTemporalFractionalSecondDigitsOption,
  getTemporalOverflowOption,
  getTemporalUnitValuedOption,
  getTimeDifferenceSettings,
  validateTemporalRoundingIncrement,
  validateTimeUnitValue,
} from "./options.js";
import { plainDateTimeSlots, plainTimeSlots, zonedDateTimeSlots } from "./slots.js";
import { negateTimeDuration, roundTimeDuration, timeDurationFromComponents } from "./time-duration.js";
import {
  type TimeRecord,
  addTime,
  compareTimeRecord,
  differenceTime,
  isValidTime,
  regulateTime,
  roundTime,
} from "./time-record.js";
import { getTimeFor } from "./time-zone.js";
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
  if (zoned !== undefined) return getTimeFor(zoned.timeZone, zoned.epochNanoseconds);
  return plainTimeSlots.get(item);
}

const MIDNIGHT: TimeRecord = { hour: 0, minute: 0, second: 0, millisecond: 0, microsecond: 0, nanosecond: 0 };

/** The property `name` of a time-like object as an integer, or undefined where it is absent. */
function readTimeField(bag: PropertyBag, name: keyof TimeRecord): number | undefined {
  const value = bag[name];
  return value === undefined ? undefined : toIntegerWithTruncation(value);
}

/** ToTemporalTimeRecord. `absent` gives the fields that `bag` does not have: midnight for a complete record. */
function toTemporalTimeRecord(bag: PropertyBag, absent: TimeRecord): TimeRecord {
  const hour = readTimeField(bag, "hour");
  const microsecond = readTimeField(bag, "microsecond");
  const millisecond = readTimeField(bag, "millisecond");
  const minute = readTimeField(bag, "minute");
  const nanosecond = readTimeField(bag, "nanosecond");
  const second = readTimeField(bag, "second");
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

/** DifferenceTemporalPlainTime. */
function differenceTemporalPlainTime(
  operation: "since" | "until",
  time: TimeRecord,
  other: unknown,
  options: unknown,
): Duration {
  const otherTime = toTemporalTime(other, undefined);
  const settings = getTimeDifferenceSettings(operation, getOptionsObject(options));
  const { roundingIncrement, smallestUnit, roundingMode } = settings;
  const difference = differenceTime(time, otherTime);
  const rounded = roundTimeDuration(difference, roundingIncrement, smallestUnit, roundingMode);
  const signed = operation === "since" ? negateTimeDuration(rounded) : rounded;
  return temporalDurationFromTimeDuration(signed, settings.largestUnit);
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
    return createTemporalTime(toTemporalTime(item, options));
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
    return createTemporalTime(addTime(time, duration));
  }

  subtract(temporalDurationLike: unknown): PlainTime {
    const time = requirePlainTime(this);
    const duration = timeDurationFromComponents(toTemporalDurationRecord(temporalDurationLike));
    return createTemporalTime(addTime(time, negateTimeDuration(duration)));
  }

  with(temporalTimeLike: unknown, options: unknown = undefined): PlainTime {
    const time = requirePlainTime(this);
    if (!isPartialTemporalObject(temporalTimeLike)) {
      throw new TypeError("expected an object with time properties and neither calendar nor timeZone");
    }
    const merged = toTemporalTimeRecord(temporalTimeLike, time);
    const overflow = getTemporalOverflowOption(getOptionsObject(options));
    return createTemporalTime(regulateTime(merged, overflow));
  }

  until(other: unknown, options: unknown = undefined): Duration {
    return differenceTemporalPlainTime("until", requirePlainTime(this), other, options);
  }

  since(other: unknown, options: unknown = undefined): Duration {
    return differenceTemporalPlainTime("since", requirePlainTime(this), other, options);
  }

  round(roundTo: unknown): PlainTime {
    const time = requirePlainTime(this);
    const options = getRoundToOptions(roundTo);
    const roundingIncrement = getRoundingIncrementOption(options);
    const roundingMode = getRoundingModeOption(options, "halfExpand");
    const smallestUnit = validateTimeUnitValue(getTemporalUnitValuedOption(options, "smallestUnit"));
    if (smallestUnit === undefined) throw new RangeError("smallestUnit is required");
    validateTemporalRoundingIncrement(roundingIncrement, maximumTemporalDurationRoundingIncrement(smallestUnit));
    return createTemporalTime(roundTime(time, roundingIncrement, smallestUnit, roundingMode));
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
    const smallestUnit = validateTimeUnitValue(getTemporalUnitValuedOption(resolved, "smallestUnit"));
    if (smallestUnit === "hour") throw new RangeError("smallestUnit must not be hour");
    const { precision, unit, increment } = toSecondsStringPrecisionRecord(smallestUnit, digits);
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

/** CreateTemporalTime without a newTarget. An arrow function: the Prepared path refuses a hoisted one (#7842). */
const createTemporalTime = (time: TimeRecord): PlainTime =>
  new PlainTime(time.hour, time.minute, time.second, time.millisecond, time.microsecond, time.nanosecond);
