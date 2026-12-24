// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — the table of Temporal units (§13.15 of the proposal, "Temporal units by descending magnitude"). A unit is its
// singular name.
import { indexOf } from "../shared/lists.js";

export type DateUnit = "year" | "month" | "week" | "day";
export type TimeUnit = "hour" | "minute" | "second" | "millisecond" | "microsecond" | "nanosecond";
export type TemporalUnit = DateUnit | TimeUnit;

export const UNITS_BY_MAGNITUDE: readonly TemporalUnit[] = [
  "year",
  "month",
  "week",
  "day",
  "hour",
  "minute",
  "second",
  "millisecond",
  "microsecond",
  "nanosecond",
];

/** LargerOfTwoTemporalUnits. */
export function largerOfTwoTemporalUnits(one: TemporalUnit, two: TemporalUnit): TemporalUnit {
  return indexOf(UNITS_BY_MAGNITUDE, one) < indexOf(UNITS_BY_MAGNITUDE, two) ? one : two;
}

/** IsCalendarUnit: whether the length depends on the calendar. */
export function isCalendarUnit(unit: TemporalUnit): boolean {
  return unit === "year" || unit === "month" || unit === "week";
}

/** The "Category" column for a value that names a unit, and undefined for any other string. */
export function temporalUnitCategory(value: string): "date" | "time" | undefined {
  const index = indexOf(UNITS_BY_MAGNITUDE, value);
  if (index < 0) return undefined;
  return index < 4 ? "date" : "time";
}

export const SECONDS_PER_DAY = 86400;
export const NANOSECONDS_PER_DAY = 8.64e13;

/** The "Length in nanoseconds" column. */
export function nanosecondsPerUnit(unit: TimeUnit | "day"): number {
  if (unit === "day") return NANOSECONDS_PER_DAY;
  if (unit === "hour") return 3.6e12;
  if (unit === "minute") return 6e10;
  if (unit === "second") return 1e9;
  if (unit === "millisecond") return 1e6;
  if (unit === "microsecond") return 1e3;
  return 1;
}

/**
 * MaximumTemporalDurationRoundingIncrement, for a time unit: a date unit has no maximum there. The 1 for a day is the
 * maximum in the `round` methods of dates with a time.
 */
export function maximumTemporalDurationRoundingIncrement(unit: TimeUnit | "day"): number {
  if (unit === "day") return 1;
  if (unit === "hour") return 24;
  if (unit === "minute" || unit === "second") return 60;
  return 1000;
}
