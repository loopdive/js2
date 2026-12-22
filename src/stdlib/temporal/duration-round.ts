// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8516 — sums, comparisons, rounding and totals of durations. Without a start a day has 24 hours, and the units above it
// have no length.
import { type PropertyBag, valueOr } from "./abstract-ops.js";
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
  type Rounding,
  differencePlainDateTimeWithRounding,
  differencePlainDateTimeWithTotal,
} from "./duration-relative.js";
import { isoDateToEpochDays } from "./iso-calendar.js";
import { abs, floor, truncate } from "./mathematical.js";
import {
  getOptionsUnlessUnit,
  getRoundingIncrementOption,
  getRoundingModeOption,
  getTemporalUnitValuedOption,
  getUnitOrOption,
  validateTemporalRoundingIncrement,
  validateTemporalUnitValue,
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
import { MIDNIGHT, balanceTime } from "./time-record.js";
import {
  NANOSECONDS_PER_DAY,
  SECONDS_PER_DAY,
  type TemporalUnit,
  type TimeUnit,
  isCalendarUnit,
  largerOfTwoTemporalUnits,
  maximumTemporalDurationRoundingIncrement,
  temporalUnitCategory,
} from "./units.js";
import {
  addZonedDateTime,
  differenceZonedDateTimeWithRounding,
  differenceZonedDateTimeWithTotal,
} from "./zoned-arithmetic.js";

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

/** DateDurationDays: the days of the date part of `duration` from `relativeTo` on. */
function dateDurationDays(duration: DurationRecord, relativeTo: PlainDateSlots): number {
  const { years, months, weeks, days } = duration;
  const { isoDate, calendar } = relativeTo;
  const later = calendarDateAdd(calendar, isoDate, createDateDuration(years, months, weeks, 0), "constrain");
  return days + isoDateToEpochDays(later) - isoDateToEpochDays(isoDate);
}

/** A duration as an exact time, the way Temporal.Duration.compare measures it. */
function toComparableTime(duration: DurationRecord, relativeTo: PlainDateSlots | undefined): TimeDuration {
  if (relativeTo === undefined) return timeDurationWith24HourDays(duration);
  const time = add24HourDays(timeDurationFromComponents(duration), dateDurationDays(duration, relativeTo));
  if (abs(time.seconds) >= 2 ** 53) throw new RangeError("duration is out of range");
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

/** The date and time `duration` after midnight of `relativeTo`, where the time of the duration first makes whole days. */
function addToMidnight(relativeTo: PlainDateSlots, duration: DurationRecord): PlainDateTimeSlots {
  const { isoDate, calendar } = relativeTo;
  const time = timeDurationWith24HourDays(duration);
  const nanoseconds = (time.seconds % SECONDS_PER_DAY) * 1e9 + time.nanoseconds;
  const days = truncate(time.seconds / SECONDS_PER_DAY) + floor(nanoseconds / NANOSECONDS_PER_DAY);
  const dateDuration = createDateDuration(duration.years, duration.months, duration.weeks, days);
  const target = calendarDateAdd(calendar, isoDate, dateDuration, "constrain");
  return { isoDate: target, time: balanceTime(nanoseconds), calendar };
}

function midnightOf(relativeTo: PlainDateSlots): PlainDateTimeSlots {
  return { isoDate: relativeTo.isoDate, time: MIDNIGHT, calendar: relativeTo.calendar };
}

/** The steps of round for a duration with a start. */
function roundRelativeTo(
  duration: DurationRecord,
  relativeTo: RelativeTo,
  largestUnit: TemporalUnit,
  rounding: Rounding,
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

/** Temporal.Duration.prototype.round, up to the creation of the object, which checks the range. */
export function roundDuration(duration: DurationRecord, roundTo: unknown): DurationRecord {
  const options = getOptionsUnlessUnit(roundTo);
  const largestOption = getTemporalUnitValuedOption(options, "largestUnit");
  const relativeTo = getTemporalRelativeToOption(options);
  const increment = getRoundingIncrementOption(options);
  const roundingMode = getRoundingModeOption(options, "halfExpand");
  const smallestOption = validateTemporalUnitValue(getUnitOrOption(roundTo, options, "smallestUnit"), "datetime");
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
  if (temporalUnitCategory(smallestUnit) === "time") {
    const maximum = maximumTemporalDurationRoundingIncrement(smallestUnit as TimeUnit);
    validateTemporalRoundingIncrement(increment, maximum, false);
  } else if (increment > 1 && largestUnit !== smallestUnit) {
    throw new RangeError("an increment of a date unit needs the same unit as largestUnit");
  }
  if (relativeTo !== undefined) {
    const rounding = { roundingIncrement: increment, smallestUnit, roundingMode };
    const { date, time } = roundRelativeTo(duration, relativeTo, largestUnit, rounding);
    return temporalDurationFromInternal(date, time, largestUnit);
  }
  rejectCalendarUnit(existingLargestUnit);
  rejectCalendarUnit(largestUnit);
  const time = timeDurationWith24HourDays(duration);
  const rounded = roundTimeDurationToUnit(time, increment, smallestUnit as TimeUnit | "day", roundingMode);
  return temporalDurationFromInternal(ZERO_DURATION, rounded, largestUnit);
}

/** Temporal.Duration.prototype.total. */
export function totalDuration(duration: DurationRecord, totalOf: unknown): number {
  const options = getOptionsUnlessUnit(totalOf);
  const relativeTo = getTemporalRelativeToOption(options);
  const unit = validateTemporalUnitValue(getUnitOrOption(totalOf, options, "unit"), "datetime");
  if (unit === undefined) throw new RangeError("unit is required");
  if (relativeTo !== undefined) return totalRelativeTo(duration, relativeTo, unit);
  rejectCalendarUnit(defaultTemporalLargestUnit(duration));
  rejectCalendarUnit(unit);
  return totalTimeDuration(timeDurationWith24HourDays(duration), unit as TimeUnit | "day");
}
