// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — Temporal.PlainTime.
import { isPartialTemporalObject, toIntegerWithTruncation } from "./abstract-ops.js";
import { constructors, createTemporalDuration, createTemporalTime } from "./create.js";
import type { Duration } from "./duration.js";
import { balanceTimeDifference } from "./duration-balance.js";
import { toTemporalDurationRecord } from "./duration-record.js";
import { getSlots, rangeError, setSlots, typeError } from "./intrinsics.js";
import { AUTO_PRECISION, timeRecordToString } from "./iso-format.js";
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
import { plainTimeSlots } from "./slots.js";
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
import { toTemporalTime, toTemporalTimeRecord } from "./to-temporal-time.js";
import { maximumTemporalDurationRoundingIncrement } from "./units.js";

/** RequireInternalSlot(value, [[InitializedTemporalTime]]), answering the slot [[Time]]. */
function requirePlainTime(value: object): TimeRecord {
  const time = getSlots(plainTimeSlots, value);
  if (time === undefined) throw typeError("receiver is not a Temporal.PlainTime");
  return time;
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
    if (!isValidTime(time)) throw rangeError("time is out of range");
    setSlots(plainTimeSlots, this, time);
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
      throw typeError("expected an object with time properties and neither calendar nor timeZone");
    }
    const merged = toTemporalTimeRecord(temporalTimeLike, time);
    const overflow = getTemporalOverflowOption(getOptionsObject(options));
    return createTemporalTime(regulateTime(merged, overflow));
  }

  until(other: unknown, options: unknown = undefined): Duration {
    const time = requirePlainTime(this);
    const difference = differenceTime(time, toTemporalTime(other, undefined));
    return createTemporalDuration(balanceTimeDifference("until", difference, options, "hour"));
  }

  since(other: unknown, options: unknown = undefined): Duration {
    const time = requirePlainTime(this);
    const difference = differenceTime(time, toTemporalTime(other, undefined));
    return createTemporalDuration(balanceTimeDifference("since", difference, options, "hour"));
  }

  round(roundTo: unknown): PlainTime {
    const time = requirePlainTime(this);
    const { smallestUnit, roundingMode, roundingIncrement } = getTimeRoundSettings(roundTo);
    validateTemporalRoundingIncrement(roundingIncrement, maximumTemporalDurationRoundingIncrement(smallestUnit), false);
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
    throw typeError("use compare() or equals() to compare Temporal.PlainTime");
  }
}

constructors.PlainTime = PlainTime;
