// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — the ten components of a duration: reading and checking them, and
// what follows from their signs.
import { areAllAbsent, readField, toIntegerIfIntegral, valueOr } from "./abstract-ops.js";
import { parseTemporalDurationString } from "./duration-parse.js";
import { type PropertyBag, isObject } from "../shared/get-option.js";
import { getSlots, rangeError, typeError } from "../shared/intrinsics.js";
import { abs, sign } from "../shared/mathematical.js";
import { durationSlots } from "./slots.js";
import { timeDurationWith24HourDays } from "./time-duration.js";
import { type TemporalUnit, UNITS_BY_MAGNITUDE, temporalUnitCategory } from "./units.js";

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

/** The components from the largest unit to the smallest, the order of the table of units. */
function durationComponents(duration: DurationRecord): number[] {
  const { years, months, weeks, days, hours, minutes, seconds, milliseconds, microseconds, nanoseconds } = duration;
  return [years, months, weeks, days, hours, minutes, seconds, milliseconds, microseconds, nanoseconds];
}

/** The position of the first component that is not 0, or -1. */
function findLeadingComponent(components: readonly number[]): number {
  for (let index = 0; index < components.length; index++) {
    if (components[index] !== 0) return index;
  }
  return -1;
}

/** Whether no component has the opposite sign of another. */
function hasOneSign(duration: DurationRecord): boolean {
  const components = durationComponents(duration);
  const direction = durationSign(duration);
  for (let index = 0; index < components.length; index++) {
    if (components[index]! * direction < 0) return false;
  }
  return true;
}

/** IsValidDuration. */
function isValidDuration(duration: DurationRecord): boolean {
  if (!hasOneSign(duration)) return false;
  const { years, months, weeks } = duration;
  if (abs(years) >= 2 ** 32 || abs(months) >= 2 ** 32 || abs(weeks) >= 2 ** 32) return false;
  return abs(timeDurationWith24HourDays(duration).seconds) < 2 ** 53;
}

/** The duration if it is valid. */
export function requireValidDuration(duration: DurationRecord): DurationRecord {
  if (!isValidDuration(duration)) throw rangeError("duration is out of range or has mixed signs");
  return duration;
}

/** ToTemporalPartialDurationRecord, with every absent component taken from `base`. */
export function toDurationRecord(bag: PropertyBag, base: DurationRecord): DurationRecord {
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
  if (areAllAbsent(components)) {
    throw typeError("expected an object with at least one duration property");
  }
  return {
    years: valueOr(years, base.years),
    months: valueOr(months, base.months),
    weeks: valueOr(weeks, base.weeks),
    days: valueOr(days, base.days),
    hours: valueOr(hours, base.hours),
    minutes: valueOr(minutes, base.minutes),
    seconds: valueOr(seconds, base.seconds),
    milliseconds: valueOr(milliseconds, base.milliseconds),
    microseconds: valueOr(microseconds, base.microseconds),
    nanoseconds: valueOr(nanoseconds, base.nanoseconds),
  };
}

/** CreateDateDurationRecord, whose range the constructor of the duration checks. */
export function createDateDuration(years: number, months: number, weeks: number, days: number): DurationRecord {
  return {
    years,
    months,
    weeks,
    days,
    hours: 0,
    minutes: 0,
    seconds: 0,
    milliseconds: 0,
    microseconds: 0,
    nanoseconds: 0,
  };
}

/** ZeroDateDuration, and the base of a duration that is read from an object. */
export const ZERO_DURATION = createDateDuration(0, 0, 0, 0);

/** CreateNegatedTemporalDuration. The constructor turns -0 into 0. */
export function negateDuration(duration: DurationRecord): DurationRecord {
  return {
    years: -duration.years,
    months: -duration.months,
    weeks: -duration.weeks,
    days: -duration.days,
    hours: -duration.hours,
    minutes: -duration.minutes,
    seconds: -duration.seconds,
    milliseconds: -duration.milliseconds,
    microseconds: -duration.microseconds,
    nanoseconds: -duration.nanoseconds,
  };
}

/** DurationSign, for a valid duration. */
export function durationSign(duration: DurationRecord): number {
  const components = durationComponents(duration);
  const index = findLeadingComponent(components);
  return index < 0 ? 0 : sign(components[index]!);
}

/** DefaultTemporalLargestUnit. */
export function defaultTemporalLargestUnit(duration: DurationRecord): TemporalUnit {
  const index = findLeadingComponent(durationComponents(duration));
  return index < 0 ? "nanosecond" : UNITS_BY_MAGNITUDE[index]!;
}

/** Whether every component of `one` equals that of `two`. */
export function hasSameComponents(one: DurationRecord, two: DurationRecord): boolean {
  const components = durationComponents(one);
  const others = durationComponents(two);
  for (let index = 0; index < components.length; index++) {
    if (components[index] !== others[index]) return false;
  }
  return true;
}

/** Whether DateDurationSign is not 0. */
export function hasDatePart(duration: DurationRecord): boolean {
  return temporalUnitCategory(defaultTemporalLargestUnit(duration)) === "date";
}

/** ToTemporalDuration, up to the creation of the object. The result is a valid duration. */
export function toTemporalDurationRecord(item: unknown): DurationRecord {
  if (isObject(item)) {
    const slots = getSlots(durationSlots, item);
    return slots === undefined ? requireValidDuration(toDurationRecord(item, ZERO_DURATION)) : slots;
  }
  if (typeof item !== "string") throw typeError("expected a duration, an object or a string");
  return requireValidDuration(parseTemporalDurationString(item));
}
