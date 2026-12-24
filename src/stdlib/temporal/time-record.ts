// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — wall-clock times. A day has 8.64e13 nanoseconds, so a time is also one exact number, its nanoseconds since
// midnight, and the arithmetic below works on that number.
import { rangeError } from "../shared/intrinsics.js";
import { floor, max, min, modulo } from "../shared/mathematical.js";
import type { Overflow } from "./options.js";
import { type RoundingMode, roundNumberToIncrement } from "./rounding.js";
import { type TimeDuration, createTimeDuration } from "./time-duration.js";
import {
  NANOSECONDS_PER_DAY,
  SECONDS_PER_DAY,
  type TimeUnit,
  maximumTemporalDurationRoundingIncrement,
  nanosecondsPerUnit,
} from "./units.js";

/** A Time Record without its [[Days]] field, which PlainTime ignores. */
export interface TimeRecord {
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  readonly millisecond: number;
  readonly microsecond: number;
  readonly nanosecond: number;
}

/** MidnightTimeRecord. */
export const MIDNIGHT: TimeRecord = { hour: 0, minute: 0, second: 0, millisecond: 0, microsecond: 0, nanosecond: 0 };

function isBetween(value: number, minimum: number, maximum: number): boolean {
  return value >= minimum && value <= maximum;
}

function clamp(value: number, maximum: number): number {
  return min(max(value, 0), maximum);
}

/** IsValidTime. */
export function isValidTime(time: TimeRecord): boolean {
  return (
    isBetween(time.hour, 0, 23) &&
    isBetween(time.minute, 0, 59) &&
    isBetween(time.second, 0, 59) &&
    isBetween(time.millisecond, 0, 999) &&
    isBetween(time.microsecond, 0, 999) &&
    isBetween(time.nanosecond, 0, 999)
  );
}

/** RegulateTime. */
export function regulateTime(time: TimeRecord, overflow: Overflow): TimeRecord {
  if (overflow === "constrain") {
    return {
      hour: clamp(time.hour, 23),
      minute: clamp(time.minute, 59),
      second: clamp(time.second, 59),
      millisecond: clamp(time.millisecond, 999),
      microsecond: clamp(time.microsecond, 999),
      nanosecond: clamp(time.nanosecond, 999),
    };
  }
  if (!isValidTime(time)) throw rangeError("time is out of range");
  return time;
}

export function nanosecondsSinceMidnight(time: TimeRecord): number {
  const seconds = (time.hour * 60 + time.minute) * 60 + time.second;
  return ((seconds * 1e3 + time.millisecond) * 1e3 + time.microsecond) * 1e3 + time.nanosecond;
}

export interface SubSecond {
  readonly millisecond: number;
  readonly microsecond: number;
  readonly nanosecond: number;
}

/** The part of a positive count of nanoseconds below one second. */
export function splitSubSecond(nanoseconds: number): SubSecond {
  return {
    millisecond: floor(nanoseconds / 1e6) % 1000,
    microsecond: floor(nanoseconds / 1e3) % 1000,
    nanosecond: nanoseconds % 1000,
  };
}

/** BalanceTime, for a time given as nanoseconds since midnight: whole days are dropped. */
export function balanceTime(nanoseconds: number): TimeRecord {
  const time = modulo(nanoseconds, NANOSECONDS_PER_DAY);
  const { millisecond, microsecond, nanosecond } = splitSubSecond(time);
  return {
    hour: floor(time / 3.6e12),
    minute: floor(time / 6e10) % 60,
    second: floor(time / 1e9) % 60,
    millisecond,
    microsecond,
    nanosecond,
  };
}

/** CompareTimeRecord. */
export function compareTimeRecord(one: TimeRecord, two: TimeRecord): number {
  const difference = nanosecondsSinceMidnight(one) - nanosecondsSinceMidnight(two);
  if (difference === 0) return 0;
  return difference < 0 ? -1 : 1;
}

/** DifferenceTime. */
export function differenceTime(one: TimeRecord, two: TimeRecord): TimeDuration {
  return createTimeDuration(0, nanosecondsSinceMidnight(two) - nanosecondsSinceMidnight(one));
}

/** AddTime as nanoseconds since midnight, which can be those of another day. Whole days of `duration` are left out. */
export function addToNanosecondsOfDay(time: TimeRecord, duration: TimeDuration): number {
  return nanosecondsSinceMidnight(time) + (duration.seconds % SECONDS_PER_DAY) * 1e9 + duration.nanoseconds;
}

/** AddTime, without the days. */
export function addTime(time: TimeRecord, duration: TimeDuration): TimeRecord {
  return balanceTime(addToNanosecondsOfDay(time, duration));
}

/**
 * RoundTime as nanoseconds since midnight, which can be those of the next midnight. Only the part of the time below the
 * next larger unit is rounded: "half-even" asks whether the quotient within that unit is odd, not the quotient within the
 * day.
 */
export function roundNanosecondsOfDay(
  time: TimeRecord,
  increment: number,
  unit: TimeUnit | "day",
  roundingMode: RoundingMode,
): number {
  const unitLength = nanosecondsPerUnit(unit);
  const total = nanosecondsSinceMidnight(time);
  const quantity = total % (unitLength * maximumTemporalDurationRoundingIncrement(unit));
  return total - quantity + roundNumberToIncrement(quantity, increment * unitLength, roundingMode);
}

/** RoundTime without the days that it carries. */
export function roundTime(time: TimeRecord, increment: number, unit: TimeUnit, roundingMode: RoundingMode): TimeRecord {
  return balanceTime(roundNanosecondsOfDay(time, increment, unit, roundingMode));
}
