// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8516 — sums, comparisons, rounding and totals of durations. A day has 24 hours here, and the units above it have no
// length: both need `relativeTo`, which comes with Temporal.PlainDate and Temporal.ZonedDateTime.
import { type PropertyBag, isObject, valueOr } from "./abstract-ops.js";
import { temporalDurationFromInternal } from "./duration-balance.js";
import {
  type DurationRecord,
  ZERO_DURATION,
  defaultTemporalLargestUnit,
  hasSameComponents,
} from "./duration-record.js";
import {
  getOptionsUnlessUnit,
  getRoundingIncrementOption,
  getRoundingModeOption,
  getTemporalUnitValuedOption,
  getUnitOrOption,
  validateTemporalRoundingIncrement,
} from "./options.js";
import {
  addTimeDuration,
  compareTimeDuration,
  createTimeDuration,
  roundTimeDuration,
  roundTimeDurationToDays,
  timeDurationWith24HourDays,
  totalTimeDuration,
} from "./time-duration.js";
import {
  SECONDS_PER_DAY,
  type TemporalUnit,
  type TimeUnit,
  isCalendarUnit,
  largerOfTwoTemporalUnits,
  maximumTemporalDurationRoundingIncrement,
} from "./units.js";

/** GetTemporalRelativeToOption, of which only the absent option is implemented. The Error is of no type a caller expects. */
function rejectRelativeToOption(options: PropertyBag): void {
  const value = options.relativeTo;
  if (value === undefined) return;
  if (!isObject(value) && typeof value !== "string") throw new TypeError("relativeTo must be an object or a string");
  throw new Error("relativeTo is not implemented");
}

function rejectCalendarUnit(unit: TemporalUnit): void {
  if (isCalendarUnit(unit)) throw new RangeError(`the length of a ${unit} depends on relativeTo`);
}

/** The larger of the largest units of two durations, which must have a fixed length. */
function largestFixedUnit(one: DurationRecord, two: DurationRecord): TemporalUnit {
  const unit = largerOfTwoTemporalUnits(defaultTemporalLargestUnit(one), defaultTemporalLargestUnit(two));
  rejectCalendarUnit(unit);
  return unit;
}

/** AddDurations, up to the creation of the object, which checks the range. */
export function addDurations(one: DurationRecord, two: DurationRecord): DurationRecord {
  const largestUnit = largestFixedUnit(one, two);
  const sum = addTimeDuration(timeDurationWith24HourDays(one), timeDurationWith24HourDays(two));
  return temporalDurationFromInternal(ZERO_DURATION, sum, largestUnit);
}

/** The steps of Temporal.Duration.compare after the conversion of the durations and of the options. */
export function compareDurations(one: DurationRecord, two: DurationRecord, options: PropertyBag): number {
  rejectRelativeToOption(options);
  if (hasSameComponents(one, two)) return 0;
  largestFixedUnit(one, two);
  return compareTimeDuration(timeDurationWith24HourDays(one), timeDurationWith24HourDays(two));
}

/** ValidateTemporalUnitValue with the unit group ~datetime~, which holds every unit. */
function validateUnitValue(value: TemporalUnit | "auto" | undefined): TemporalUnit | undefined {
  if (value === "auto") throw new RangeError("auto is not a unit");
  return value;
}

/** Temporal.Duration.prototype.round, up to the creation of the object, which checks the range. */
export function roundDuration(duration: DurationRecord, roundTo: unknown): DurationRecord {
  const options = getOptionsUnlessUnit(roundTo);
  const largestOption = getTemporalUnitValuedOption(options, "largestUnit");
  rejectRelativeToOption(options);
  const increment = getRoundingIncrementOption(options);
  const roundingMode = getRoundingModeOption(options, "halfExpand");
  const smallestOption = validateUnitValue(getUnitOrOption(roundTo, options, "smallestUnit"));
  const smallestUnit = valueOr(smallestOption, "nanosecond");
  const existingLargestUnit = defaultTemporalLargestUnit(duration);
  if (largestOption === undefined && smallestOption === undefined) {
    throw new RangeError("smallestUnit or largestUnit is required");
  }
  const largestUnit =
    largestOption === undefined || largestOption === "auto"
      ? largerOfTwoTemporalUnits(existingLargestUnit, smallestUnit)
      : largestOption;
  if (largerOfTwoTemporalUnits(largestUnit, smallestUnit) !== largestUnit) {
    throw new RangeError("smallestUnit must not be larger than largestUnit");
  }
  const isDay = smallestUnit === "day";
  if (!isDay && !isCalendarUnit(smallestUnit)) {
    const maximum = maximumTemporalDurationRoundingIncrement(smallestUnit as TimeUnit);
    validateTemporalRoundingIncrement(increment, maximum, false);
  }
  rejectCalendarUnit(existingLargestUnit);
  rejectCalendarUnit(largestUnit);
  const time = timeDurationWith24HourDays(duration);
  const rounded = isDay
    ? createTimeDuration(roundTimeDurationToDays(time, increment, roundingMode) * SECONDS_PER_DAY, 0)
    : roundTimeDuration(time, increment, smallestUnit as TimeUnit, roundingMode);
  return temporalDurationFromInternal(ZERO_DURATION, rounded, largestUnit);
}

/** Temporal.Duration.prototype.total. */
export function totalDuration(duration: DurationRecord, totalOf: unknown): number {
  const options = getOptionsUnlessUnit(totalOf);
  rejectRelativeToOption(options);
  const unit = validateUnitValue(getUnitOrOption(totalOf, options, "unit"));
  if (unit === undefined) throw new RangeError("unit is required");
  rejectCalendarUnit(defaultTemporalLargestUnit(duration));
  rejectCalendarUnit(unit);
  return totalTimeDuration(timeDurationWith24HourDays(duration), unit as TimeUnit | "day");
}
