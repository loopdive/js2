// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8516 — from an exact time duration to the components of a duration.
import { type DurationRecord, ZERO_DURATION } from "./duration-record.js";
import { getOptionsObject } from "../shared/get-option.js";
import { truncate } from "../shared/mathematical.js";
import { getDifferenceSettings } from "./options.js";
import { type TimeDuration, inUnitsOfSecond, negateTimeDuration, roundTimeDuration } from "./time-duration.js";
import { type TemporalUnit, type TimeUnit, temporalUnitCategory } from "./units.js";

/** CombineDateAndTimeDuration for balanced time components, with `days` more than in the date part of `date`. */
function combineDuration(
  date: DurationRecord,
  days: number,
  hours: number,
  minutes: number,
  seconds: number,
  milliseconds: number,
  microseconds: number,
  nanoseconds: number,
): DurationRecord {
  const { years, months, weeks } = date;
  return {
    years,
    months,
    weeks,
    days: date.days + days,
    hours,
    minutes,
    seconds,
    milliseconds,
    microseconds,
    nanoseconds,
  };
}

/**
 * TemporalDurationFromInternal for the date part of `date` and an exact time, up to the creation of the object. The
 * caller checks the range: a component can be rounded up beyond it.
 */
export function temporalDurationFromInternal(
  date: DurationRecord,
  time: TimeDuration,
  largestUnit: TemporalUnit,
): DurationRecord {
  const { seconds, nanoseconds: fraction } = time;
  const milliseconds = truncate(fraction / 1e6);
  const microseconds = truncate(fraction / 1e3);
  const nanosecond = fraction % 1e3;
  const microsecond = microseconds % 1e3;
  const second = seconds % 60;
  const minutes = truncate(seconds / 60);
  const hours = truncate(seconds / 3600);
  if (temporalUnitCategory(largestUnit) === "date") {
    const days = truncate(hours / 24);
    return combineDuration(date, days, hours % 24, minutes % 60, second, milliseconds, microsecond, nanosecond);
  }
  if (largestUnit === "hour") {
    return combineDuration(date, 0, hours, minutes % 60, second, milliseconds, microsecond, nanosecond);
  }
  if (largestUnit === "minute") {
    return combineDuration(date, 0, 0, minutes, second, milliseconds, microsecond, nanosecond);
  }
  if (largestUnit === "second") {
    return combineDuration(date, 0, 0, 0, seconds, milliseconds, microsecond, nanosecond);
  }
  if (largestUnit === "millisecond") {
    const total = inUnitsOfSecond(seconds, 1e3, milliseconds);
    return combineDuration(date, 0, 0, 0, 0, total, microsecond, nanosecond);
  }
  if (largestUnit === "microsecond") {
    return combineDuration(date, 0, 0, 0, 0, 0, inUnitsOfSecond(seconds, 1e6, microseconds), nanosecond);
  }
  return combineDuration(date, 0, 0, 0, 0, 0, 0, inUnitsOfSecond(seconds, 1e9, fraction));
}

/**
 * The steps that DifferenceTemporalPlainTime and DifferenceTemporalInstant share, from the options to the duration, for
 * the exact `difference` from the receiver to the other operand.
 */
export function balanceTimeDifference(
  operation: "since" | "until",
  difference: TimeDuration,
  options: unknown,
  smallestLargestDefaultUnit: TimeUnit,
): DurationRecord {
  const settings = getDifferenceSettings(operation, getOptionsObject(options), "time", smallestLargestDefaultUnit);
  const { roundingIncrement, smallestUnit, roundingMode, largestUnit } = settings;
  const rounded = roundTimeDuration(difference, roundingIncrement, smallestUnit as TimeUnit, roundingMode);
  const directed = operation === "since" ? negateTimeDuration(rounded) : rounded;
  return temporalDurationFromInternal(ZERO_DURATION, directed, largestUnit);
}
