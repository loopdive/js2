// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8516 — sums, comparisons, rounding and totals of durations. Without a start a day has 24 hours, and the units above it
// have no length.
import { valueOr } from "./abstract-ops.js";
import { calendarDateAdd } from "./calendar-date.js";
import { temporalDurationFromInternal } from "./duration-balance.js";
import {
  type DurationRecord,
  ZERO_DURATION,
  createDateDuration,
  defaultTemporalLargestUnit,
  hasDatePart,
  hasSameComponents,
} from "./duration-record.js";
import {
  type InternalDuration,
  differencePlainDateTimeWithRounding,
  differencePlainDateTimeWithTotal,
} from "./duration-relative.js";
import { type PropertyBag } from "../shared/get-option.js";
import { rangeError } from "../shared/intrinsics.js";
import { isoDateToEpochDays } from "./iso-calendar.js";
import { addDurationToISODateTime } from "./iso-date-time.js";
import { abs } from "../shared/mathematical.js";
import {
  type RoundSettings,
  getOptionsUnlessUnit,
  getRoundingIncrementOption,
  getRoundingModeOption,
  getTemporalUnitValuedOption,
  getUnitOrOption,
  validateTemporalUnitValue,
  validateUnitsAndIncrement,
} from "./options.js";
import { type RelativeTo, getTemporalRelativeToOption } from "./relative-to.js";
import type { PlainDateSlots, PlainDateTimeSlots } from "./slots.js";
import {
  type TimeDuration,
  add24HourDays,
  addTimeDuration,
  compareTimeDuration,
  roundTimeDurationToUnit,
  timeDurationFromComponents,
  timeDurationWith24HourDays,
  totalTimeDuration,
} from "./time-duration.js";
import { MIDNIGHT } from "./time-record.js";
import {
  type TemporalUnit,
  type TimeUnit,
  isCalendarUnit,
  largerOfTwoTemporalUnits,
  temporalUnitCategory,
} from "./units.js";
import {
  addZonedDateTime,
  differenceZonedDateTimeWithRounding,
  differenceZonedDateTimeWithTotal,
  largestTimeUnit,
} from "./zoned-arithmetic.js";

function rejectCalendarUnit(unit: TemporalUnit): void {
  if (isCalendarUnit(unit)) throw rangeError(`the length of a ${unit} depends on relativeTo`);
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

/** DateDurationDays: the days of the date part of `duration` from `relativeTo` on. */
function dateDurationDays(duration: DurationRecord, relativeTo: PlainDateSlots): number {
  const { years, months, weeks, days } = duration;
  if (years === 0 && months === 0 && weeks === 0) return days;
  const { isoDate, calendar } = relativeTo;
  const later = calendarDateAdd(calendar, isoDate, createDateDuration(years, months, weeks, 0), "constrain");
  return days + isoDateToEpochDays(later) - isoDateToEpochDays(isoDate);
}

/** A duration as an exact time, the way Temporal.Duration.compare measures it. */
function toComparableTime(duration: DurationRecord, relativeTo: PlainDateSlots | undefined): TimeDuration {
  if (relativeTo === undefined) return timeDurationWith24HourDays(duration);
  const time = add24HourDays(timeDurationFromComponents(duration), dateDurationDays(duration, relativeTo));
  if (abs(time.seconds) >= 2 ** 53) throw rangeError("duration is out of range");
  return time;
}

/** The steps of Temporal.Duration.compare after the conversion of the durations and of the options. */
export function compareDurations(one: DurationRecord, two: DurationRecord, options: PropertyBag): number {
  const relativeTo = getTemporalRelativeToOption(options);
  if (hasSameComponents(one, two)) return 0;
  if (relativeTo === undefined) largestFixedUnit(one, two);
  else if (relativeTo.zoned !== undefined && (hasDatePart(one) || hasDatePart(two))) {
    const oneEnd = addZonedDateTime(relativeTo.zoned, one, "constrain");
    return compareTimeDuration(oneEnd, addZonedDateTime(relativeTo.zoned, two, "constrain"));
  }
  const plain = relativeTo === undefined ? undefined : relativeTo.plain;
  return compareTimeDuration(toComparableTime(one, plain), toComparableTime(two, plain));
}

function midnightOf(relativeTo: PlainDateSlots): PlainDateTimeSlots {
  return { isoDate: relativeTo.isoDate, time: MIDNIGHT, calendar: relativeTo.calendar };
}

/** The date and time `duration` after midnight of `relativeTo`. */
function addToMidnight(relativeTo: PlainDateSlots, duration: DurationRecord): PlainDateTimeSlots {
  return addDurationToISODateTime(midnightOf(relativeTo), duration, "constrain");
}

/** The steps of round for a duration with a start. */
function roundRelativeTo(
  duration: DurationRecord,
  relativeTo: RelativeTo,
  largestUnit: TemporalUnit,
  rounding: RoundSettings<TemporalUnit>,
): InternalDuration {
  const { plain, zoned } = relativeTo;
  if (zoned === undefined) {
    const target = addToMidnight(plain, duration);
    return differencePlainDateTimeWithRounding(midnightOf(plain), target, largestUnit, rounding);
  }
  const target = addZonedDateTime(zoned, duration, "constrain");
  return differenceZonedDateTimeWithRounding(zoned, target, largestUnit, rounding);
}

/** The steps of total for a duration with a start. */
function totalRelativeTo(duration: DurationRecord, relativeTo: RelativeTo, unit: TemporalUnit): number {
  const { plain, zoned } = relativeTo;
  if (zoned === undefined) {
    return differencePlainDateTimeWithTotal(midnightOf(plain), addToMidnight(plain, duration), unit);
  }
  return differenceZonedDateTimeWithTotal(zoned, addZonedDateTime(zoned, duration, "constrain"), unit);
}

/** The steps of round that read and validate the options, for a duration whose largest unit is `existingLargestUnit`. */
function getDurationRoundSettings(existingLargestUnit: TemporalUnit, roundTo: unknown) {
  const options = getOptionsUnlessUnit(roundTo);
  const largestOption = getTemporalUnitValuedOption(options, "largestUnit");
  const relativeTo = getTemporalRelativeToOption(options);
  const roundingIncrement = getRoundingIncrementOption(options);
  const roundingMode = getRoundingModeOption(options, "halfExpand");
  const smallestOption = validateTemporalUnitValue(getUnitOrOption(roundTo, options, "smallestUnit"), "datetime");
  if (largestOption === undefined && smallestOption === undefined) {
    throw rangeError("smallestUnit or largestUnit is required");
  }
  const smallestUnit = valueOr(smallestOption, "nanosecond");
  const requestedLargest = largestOption === "auto" ? undefined : largestOption;
  const largestUnit = valueOr(requestedLargest, largerOfTwoTemporalUnits(existingLargestUnit, smallestUnit));
  validateUnitsAndIncrement(largestUnit, smallestUnit, roundingIncrement);
  if (roundingIncrement > 1 && largestUnit !== smallestUnit && temporalUnitCategory(smallestUnit) === "date") {
    throw rangeError("an increment of a date unit needs the same unit as largestUnit");
  }
  return { relativeTo, largestUnit, rounding: { smallestUnit, roundingMode, roundingIncrement } };
}

/** Temporal.Duration.prototype.round, up to the creation of the object, which checks the range. */
export function roundDuration(duration: DurationRecord, roundTo: unknown): DurationRecord {
  const existingLargestUnit = defaultTemporalLargestUnit(duration);
  const { relativeTo, largestUnit, rounding } = getDurationRoundSettings(existingLargestUnit, roundTo);
  if (relativeTo !== undefined) {
    const { date, time } = roundRelativeTo(duration, relativeTo, largestUnit, rounding);
    const isZoned = relativeTo.zoned !== undefined;
    return temporalDurationFromInternal(date, time, isZoned ? largestTimeUnit(largestUnit) : largestUnit);
  }
  rejectCalendarUnit(existingLargestUnit);
  rejectCalendarUnit(largestUnit);
  const { smallestUnit, roundingMode, roundingIncrement } = rounding;
  const time = timeDurationWith24HourDays(duration);
  const rounded = roundTimeDurationToUnit(time, roundingIncrement, smallestUnit as TimeUnit | "day", roundingMode);
  return temporalDurationFromInternal(ZERO_DURATION, rounded, largestUnit);
}

/** Temporal.Duration.prototype.total. */
export function totalDuration(duration: DurationRecord, totalOf: unknown): number {
  const options = getOptionsUnlessUnit(totalOf);
  const relativeTo = getTemporalRelativeToOption(options);
  const unit = validateTemporalUnitValue(getUnitOrOption(totalOf, options, "unit"), "datetime");
  if (unit === undefined) throw rangeError("unit is required");
  if (relativeTo !== undefined) return totalRelativeTo(duration, relativeTo, unit);
  rejectCalendarUnit(defaultTemporalLargestUnit(duration));
  rejectCalendarUnit(unit);
  return totalTimeDuration(timeDurationWith24HourDays(duration), unit as TimeUnit | "day");
}
