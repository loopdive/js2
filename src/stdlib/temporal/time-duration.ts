// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — time durations: up to 2^53 seconds in nanoseconds, which one number cannot hold. A duration is a pair of whole
// seconds and nanoseconds within the second, both of the duration's sign.
import type { DurationRecord } from "./duration-record.js";
import { abs, max, sign } from "../shared/mathematical.js";
import { type RoundingMode, roundNumberToIncrement } from "./rounding.js";
import { NANOSECONDS_PER_DAY, SECONDS_PER_DAY, type TimeUnit, nanosecondsPerUnit } from "./units.js";

export interface TimeDuration {
  readonly seconds: number;
  readonly nanoseconds: number;
}

/** A sum of whole seconds and a safe integer of nanoseconds, of any signs. */
export function createTimeDuration(seconds: number, nanoseconds: number): TimeDuration {
  const rest = nanoseconds % 1e9;
  const wholeSeconds = seconds + (nanoseconds - rest) / 1e9;
  if (wholeSeconds > 0 && rest < 0) return { seconds: wholeSeconds - 1, nanoseconds: rest + 1e9 };
  if (wholeSeconds < 0 && rest > 0) return { seconds: wholeSeconds + 1, nanoseconds: rest - 1e9 };
  return { seconds: wholeSeconds, nanoseconds: rest };
}

/** AddTimeDuration, before its range check: a sum beyond 2^53 seconds is inexact and out of range for every caller. */
export function addTimeDuration(one: TimeDuration, two: TimeDuration): TimeDuration {
  return createTimeDuration(one.seconds + two.seconds, one.nanoseconds + two.nanoseconds);
}

/** The time part of CreateNegatedTemporalDuration. */
export function negateTimeDuration(duration: TimeDuration): TimeDuration {
  return { seconds: -duration.seconds, nanoseconds: -duration.nanoseconds };
}

/** CompareTimeDuration, and CompareEpochNanoseconds for two exact times. */
export function compareTimeDuration(one: TimeDuration, two: TimeDuration): number {
  return timeDurationSign(addTimeDuration(one, negateTimeDuration(two)));
}

/**
 * The whole seconds in `amount` units of which `perSecond` make one. `amount` can be far beyond 2^53, where
 * `amount / perSecond` may round to the next integer. Both remainders and both divisions here are exact for a result
 * below 2^53.
 */
function wholeSecondsIn(amount: number, perSecond: number): number {
  const block = perSecond * 2 ** 21;
  const rest = amount % block;
  return ((amount - rest) / block) * 2 ** 21 + (rest - (rest % perSecond)) / perSecond;
}

/** TimeDurationFromComponents for the components from seconds down. They have one sign, as in every valid duration. */
export function timeDurationOfSeconds(duration: DurationRecord): TimeDuration {
  const { seconds, milliseconds, microseconds, nanoseconds } = duration;
  return createTimeDuration(
    seconds + wholeSecondsIn(milliseconds, 1e3) + wholeSecondsIn(microseconds, 1e6) + wholeSecondsIn(nanoseconds, 1e9),
    (milliseconds % 1e3) * 1e6 + (microseconds % 1e6) * 1e3 + (nanoseconds % 1e9),
  );
}

/** TimeDurationFromComponents. */
export function timeDurationFromComponents(duration: DurationRecord): TimeDuration {
  const { seconds, nanoseconds } = timeDurationOfSeconds(duration);
  return createTimeDuration(duration.hours * 3600 + duration.minutes * 60 + seconds, nanoseconds);
}

/** Add24HourDaysToTimeDuration, before its range check. */
export function add24HourDays(duration: TimeDuration, days: number): TimeDuration {
  return createTimeDuration(duration.seconds + days * SECONDS_PER_DAY, duration.nanoseconds);
}

/** The [[Time]] of ToInternalDurationRecordWith24HourDays. */
export function timeDurationWith24HourDays(duration: DurationRecord): TimeDuration {
  return add24HourDays(timeDurationFromComponents(duration), duration.days);
}

/** TimeDurationSign. */
export function timeDurationSign(duration: TimeDuration): number {
  return sign(duration.seconds + duration.nanoseconds);
}

/**
 * RoundTimeDuration, for an increment that ValidateTemporalRoundingIncrement admits. Two increments, or two seconds when
 * the increment is smaller, are taken off before rounding: that keeps the rest a safe integer and its quotient's parity.
 */
export function roundTimeDuration(
  duration: TimeDuration,
  increment: number,
  unit: TimeUnit,
  roundingMode: RoundingMode,
): TimeDuration {
  const divisor = nanosecondsPerUnit(unit) * increment;
  const rest = duration.seconds % (2 * max(1, divisor / 1e9));
  const rounded = roundNumberToIncrement(rest * 1e9 + duration.nanoseconds, divisor, roundingMode);
  return createTimeDuration(duration.seconds - rest, rounded);
}

/**
 * RoundTimeDuration for days, of which `increment` can be up to 10^9, in days. Rounding only compares the part of a day
 * with nothing and with one half, so a quarter stands for every smaller part and three quarters for every larger one.
 */
function roundTimeDurationToDays(duration: TimeDuration, increment: number, roundingMode: RoundingMode): number {
  const restSeconds = duration.seconds % SECONDS_PER_DAY;
  const days = (duration.seconds - restSeconds) / SECONDS_PER_DAY;
  const rest = restSeconds * 1e9 + duration.nanoseconds;
  const part = (2 + sign(abs(rest) - NANOSECONDS_PER_DAY / 2)) / 4;
  return roundNumberToIncrement(days + sign(rest) * part, increment, roundingMode);
}

/** RoundTimeDuration for the units of a fixed length. */
export function roundTimeDurationToUnit(
  duration: TimeDuration,
  increment: number,
  unit: TimeUnit | "day",
  roundingMode: RoundingMode,
): TimeDuration {
  if (unit !== "day") return roundTimeDuration(duration, increment, unit, roundingMode);
  return createTimeDuration(roundTimeDurationToDays(duration, increment, roundingMode) * SECONDS_PER_DAY, 0);
}

/**
 * `seconds` × `perSecond` + `rest` as the nearest Number. The two summands of the last addition are exact, because
 * `perSecond` is a power of ten up to 10^9 and has at most 21 significant bits.
 */
export function inUnitsOfSecond(seconds: number, perSecond: number, rest: number): number {
  const low = seconds % 2 ** 21;
  return (seconds - low) * perSecond + (low * perSecond + rest);
}

/**
 * `whole` + `rest` / `divisor` as the nearest Number, for `whole` below 2^53, 0 ≤ `rest` ≤ `divisor` and `divisor` > 0. The
 * quotient is extended bit by bit to the 53 that a Number holds; what is left then decides the only rounding.
 */
export function nearestQuotient(whole: number, rest: TimeDuration, divisor: TimeDuration): number {
  const negatedDivisor = negateTimeDuration(divisor);
  let quotient = whole;
  let scale = 1;
  let double = addTimeDuration(rest, rest);
  while (quotient < 2 ** 52 && timeDurationSign(double) !== 0) {
    const difference = addTimeDuration(double, negatedDivisor);
    const isOne = timeDurationSign(difference) >= 0;
    quotient = isOne ? 2 * quotient + 1 : 2 * quotient;
    scale *= 2;
    const left = isOne ? difference : double;
    double = addTimeDuration(left, left);
  }
  const half = compareTimeDuration(double, divisor);
  return (half > 0 || (half === 0 && quotient % 2 === 1) ? quotient + 1 : quotient) / scale;
}

/** The total of a time duration that is not negative. */
function totalMagnitude(seconds: number, nanoseconds: number, unitLength: number): number {
  const divisor = createTimeDuration(0, unitLength);
  if (unitLength >= 1e9) {
    const restSeconds = seconds % divisor.seconds;
    return nearestQuotient((seconds - restSeconds) / divisor.seconds, { seconds: restSeconds, nanoseconds }, divisor);
  }
  const rest = nanoseconds % unitLength;
  const units = (nanoseconds - rest) / unitLength;
  const whole = inUnitsOfSecond(seconds, 1e9 / unitLength, units);
  if (whole < 2 ** 53) return nearestQuotient(whole, { seconds: 0, nanoseconds: rest }, divisor);
  // Numbers are whole here, and so are the midpoints between them: any part of a unit does what one half does.
  return inUnitsOfSecond(seconds, 1e9 / unitLength, rest === 0 ? units : units + 0.5);
}

/** TotalTimeDuration. */
export function totalTimeDuration(duration: TimeDuration, unit: TimeUnit | "day"): number {
  const magnitude = totalMagnitude(abs(duration.seconds), abs(duration.nanoseconds), nanosecondsPerUnit(unit));
  return duration.seconds < 0 || duration.nanoseconds < 0 ? -magnitude : magnitude;
}
