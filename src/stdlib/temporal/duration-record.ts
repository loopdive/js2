// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — the ten components of a duration: reading them from a property bag and checking them.
import { type PropertyBag, readField, toIntegerIfIntegral, valueOr } from "./abstract-ops.js";
import { abs, truncate } from "./mathematical.js";
import { getOptionsObject, getTimeDifferenceSettings } from "./options.js";
import {
  type TimeDuration,
  negateTimeDuration,
  roundTimeDuration,
  timeDurationFromComponents,
} from "./time-duration.js";
import type { TimeUnit } from "./units.js";

export interface DurationRecord {
  readonly years: number;
  readonly months: number;
  readonly weeks: number;
  readonly days: number;
  readonly hours: number;
  readonly minutes: number;
  readonly seconds: number;
  readonly milliseconds: number;
  readonly microseconds: number;
  readonly nanoseconds: number;
}

/** Whether no component has the opposite sign of another. */
function hasOneSign(duration: DurationRecord): boolean {
  const { years, months, weeks, days, hours, minutes, seconds, milliseconds, microseconds, nanoseconds } = duration;
  const components = [years, months, weeks, days, hours, minutes, seconds, milliseconds, microseconds, nanoseconds];
  return !(components.some((component) => component < 0) && components.some((component) => component > 0));
}

/** IsValidDuration. */
export function isValidDuration(duration: DurationRecord): boolean {
  if (!hasOneSign(duration)) return false;
  const { years, months, weeks, days } = duration;
  if (abs(years) >= 2 ** 32 || abs(months) >= 2 ** 32 || abs(weeks) >= 2 ** 32) return false;
  return abs(timeDurationFromComponents(duration).seconds + days * 86400) < 2 ** 53;
}

/** ToTemporalPartialDurationRecord with every absent component set to 0, as ToTemporalDuration uses it. */
export function toDurationRecord(bag: PropertyBag): DurationRecord {
  const days = readField(bag, "days", toIntegerIfIntegral);
  const hours = readField(bag, "hours", toIntegerIfIntegral);
  const microseconds = readField(bag, "microseconds", toIntegerIfIntegral);
  const milliseconds = readField(bag, "milliseconds", toIntegerIfIntegral);
  const minutes = readField(bag, "minutes", toIntegerIfIntegral);
  const months = readField(bag, "months", toIntegerIfIntegral);
  const nanoseconds = readField(bag, "nanoseconds", toIntegerIfIntegral);
  const seconds = readField(bag, "seconds", toIntegerIfIntegral);
  const weeks = readField(bag, "weeks", toIntegerIfIntegral);
  const years = readField(bag, "years", toIntegerIfIntegral);
  const components = [years, months, weeks, days, hours, minutes, seconds, milliseconds, microseconds, nanoseconds];
  if (components.every((component) => component === undefined)) {
    throw new TypeError("expected an object with at least one duration property");
  }
  return {
    years: valueOr(years, 0),
    months: valueOr(months, 0),
    weeks: valueOr(weeks, 0),
    days: valueOr(days, 0),
    hours: valueOr(hours, 0),
    minutes: valueOr(minutes, 0),
    seconds: valueOr(seconds, 0),
    milliseconds: valueOr(milliseconds, 0),
    microseconds: valueOr(microseconds, 0),
    nanoseconds: valueOr(nanoseconds, 0),
  };
}

function createTimeOnlyDuration(
  hours: number,
  minutes: number,
  seconds: number,
  milliseconds: number,
  microseconds: number,
  nanoseconds: number,
): DurationRecord {
  return {
    years: 0,
    months: 0,
    weeks: 0,
    days: 0,
    hours,
    minutes,
    seconds,
    milliseconds,
    microseconds,
    nanoseconds,
  };
}

/**
 * `seconds` × `perSecond` + `rest` as the nearest Number. The two summands of the last addition are exact, because
 * `perSecond` is a power of ten up to 10^9 and has at most 21 significant bits.
 */
function inUnitsOfSecond(seconds: number, perSecond: number, rest: number): number {
  const low = seconds % 2 ** 21;
  return (seconds - low) * perSecond + (low * perSecond + rest);
}

/** TemporalDurationFromInternal without a date part, up to the creation of the object. */
function balanceTimeDuration(duration: TimeDuration, largestUnit: TimeUnit): DurationRecord {
  const { seconds, nanoseconds: fraction } = duration;
  const milliseconds = truncate(fraction / 1e6);
  const microseconds = truncate(fraction / 1e3);
  const nanosecond = fraction % 1e3;
  const microsecond = microseconds % 1e3;
  if (largestUnit === "hour") {
    const hours = truncate(seconds / 3600);
    const minutes = truncate(seconds / 60) % 60;
    return createTimeOnlyDuration(hours, minutes, seconds % 60, milliseconds, microsecond, nanosecond);
  }
  if (largestUnit === "minute") {
    const minutes = truncate(seconds / 60);
    return createTimeOnlyDuration(0, minutes, seconds % 60, milliseconds, microsecond, nanosecond);
  }
  if (largestUnit === "second") {
    return createTimeOnlyDuration(0, 0, seconds, milliseconds, microsecond, nanosecond);
  }
  if (largestUnit === "millisecond") {
    return createTimeOnlyDuration(0, 0, 0, inUnitsOfSecond(seconds, 1e3, milliseconds), microsecond, nanosecond);
  }
  if (largestUnit === "microsecond") {
    return createTimeOnlyDuration(0, 0, 0, 0, inUnitsOfSecond(seconds, 1e6, microseconds), nanosecond);
  }
  return createTimeOnlyDuration(0, 0, 0, 0, 0, inUnitsOfSecond(seconds, 1e9, fraction));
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
  const settings = getTimeDifferenceSettings(operation, getOptionsObject(options), smallestLargestDefaultUnit);
  const { roundingIncrement, smallestUnit, roundingMode } = settings;
  const rounded = roundTimeDuration(difference, roundingIncrement, smallestUnit, roundingMode);
  return balanceTimeDuration(operation === "since" ? negateTimeDuration(rounded) : rounded, settings.largestUnit);
}

/** Whether DefaultTemporalLargestUnit is a date unit. */
export function hasDatePart(duration: DurationRecord): boolean {
  return duration.years !== 0 || duration.months !== 0 || duration.weeks !== 0 || duration.days !== 0;
}
