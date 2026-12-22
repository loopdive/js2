// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — time durations: up to 2^53 seconds in nanoseconds, which one number cannot hold. A duration is a pair of whole
// seconds and nanoseconds within the second, both of the duration's sign.
import type { DurationRecord } from "./duration-record.js";
import { type RoundingMode, roundNumberToIncrement } from "./rounding.js";
import { type TimeUnit, nanosecondsPerUnit } from "./units.js";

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

/** TimeDurationFromComponents. The components have one sign, as in every valid duration. */
export function timeDurationFromComponents(duration: DurationRecord): TimeDuration {
  const { hours, minutes, seconds, milliseconds, microseconds, nanoseconds } = duration;
  return createTimeDuration(
    hours * 3600 +
      minutes * 60 +
      seconds +
      wholeSecondsIn(milliseconds, 1e3) +
      wholeSecondsIn(microseconds, 1e6) +
      wholeSecondsIn(nanoseconds, 1e9),
    (milliseconds % 1e3) * 1e6 + (microseconds % 1e6) * 1e3 + (nanoseconds % 1e9),
  );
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
  const rest = duration.seconds % (2 * Math.max(1, divisor / 1e9));
  const rounded = roundNumberToIncrement(rest * 1e9 + duration.nanoseconds, divisor, roundingMode);
  return createTimeDuration(duration.seconds - rest, rounded);
}
