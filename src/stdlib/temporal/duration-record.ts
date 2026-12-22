// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — the ten components of a duration: reading them from a property bag and checking them.
import { type PropertyBag, toIntegerIfIntegral, valueOr } from "./abstract-ops.js";
import { abs } from "./mathematical.js";
import { timeDurationFromComponents } from "./time-duration.js";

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

/** The component `name` of `bag`, or undefined where the property is absent. */
function readComponent(bag: PropertyBag, name: keyof DurationRecord): number | undefined {
  const value = bag[name];
  return value === undefined ? undefined : toIntegerIfIntegral(value);
}

/** ToTemporalPartialDurationRecord with every absent component set to 0, as ToTemporalDuration uses it. */
export function toDurationRecord(bag: PropertyBag): DurationRecord {
  const days = readComponent(bag, "days");
  const hours = readComponent(bag, "hours");
  const microseconds = readComponent(bag, "microseconds");
  const milliseconds = readComponent(bag, "milliseconds");
  const minutes = readComponent(bag, "minutes");
  const months = readComponent(bag, "months");
  const nanoseconds = readComponent(bag, "nanoseconds");
  const seconds = readComponent(bag, "seconds");
  const weeks = readComponent(bag, "weeks");
  const years = readComponent(bag, "years");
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
