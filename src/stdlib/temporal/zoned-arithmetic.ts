// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8527 — sums and differences of zoned date-times: dates are counted on the local calendar, times are exact.
import { calendarDateAdd } from "./calendar-date.js";
import { temporalDurationFromInternal } from "./duration-balance.js";
import { type DurationRecord, ZERO_DURATION, hasDatePart, negateDuration } from "./duration-record.js";
import {
  type InternalDuration,
  type RelativeOrigin,
  differenceISODateTime,
  roundRelativeDuration,
  totalRelativeDuration,
} from "./duration-relative.js";
import { type EpochNanoseconds, addInstant, timeDurationFromEpochDifference } from "./epoch.js";
import { getOptionsObject } from "../shared/get-option.js";
import { rangeError } from "../shared/intrinsics.js";
import { type Overflow, type RoundSettings, getDifferenceSettings } from "./options.js";
import type { ZonedDateTimeSlots } from "./slots.js";
import {
  compareTimeDuration,
  roundTimeDuration,
  timeDurationFromComponents,
  totalTimeDuration,
} from "./time-duration.js";
import { getEpochNanosecondsFor, getISODateTimeFor, timeZoneEquals } from "./time-zone.js";
import { type TemporalUnit, type TimeUnit, temporalUnitCategory } from "./units.js";

/** AddZonedDateTime for a whole duration. Without a date part the calendar is not asked. */
export function addZonedDateTime(
  zoned: ZonedDateTimeSlots,
  duration: DurationRecord,
  overflow: Overflow,
): EpochNanoseconds {
  const { epochNanoseconds, timeZone, calendar } = zoned;
  const exactTime = timeDurationFromComponents(duration);
  if (!hasDatePart(duration)) return addInstant(epochNanoseconds, exactTime);
  const { isoDate, time } = getISODateTimeFor(timeZone, epochNanoseconds);
  const added = calendarDateAdd(calendar, isoDate, duration, overflow);
  return addInstant(getEpochNanosecondsFor(timeZone, added, time), exactTime);
}

/** The local date and time of an exact time in the time zone and calendar of `zoned`. */
function toLocalDateTime(zoned: ZonedDateTimeSlots, epochNanoseconds: EpochNanoseconds): RelativeOrigin {
  const { timeZone, calendar } = zoned;
  const { isoDate, time } = getISODateTimeFor(timeZone, epochNanoseconds);
  return { isoDate, time, calendar, timeZone };
}

/** DifferenceZonedDateTimeWithRounding from `zoned` to an exact time, with DifferenceInstant for a largest unit of time. */
export function differenceZonedDateTimeWithRounding(
  zoned: ZonedDateTimeSlots,
  destination: EpochNanoseconds,
  largestUnit: TemporalUnit,
  rounding: RoundSettings<TemporalUnit>,
): InternalDuration {
  const { roundingIncrement, smallestUnit, roundingMode } = rounding;
  if (temporalUnitCategory(largestUnit) === "time") {
    const difference = timeDurationFromEpochDifference(destination, zoned.epochNanoseconds);
    const time = roundTimeDuration(difference, roundingIncrement, smallestUnit as TimeUnit, roundingMode);
    return { date: ZERO_DURATION, time };
  }
  const origin = toLocalDateTime(zoned, zoned.epochNanoseconds);
  const difference = differenceISODateTime(origin, toLocalDateTime(zoned, destination), largestUnit);
  if (smallestUnit === "nanosecond" && roundingIncrement === 1) return difference;
  return roundRelativeDuration(difference, destination, origin, largestUnit, rounding);
}

/** DifferenceZonedDateTimeWithTotal. */
export function differenceZonedDateTimeWithTotal(
  zoned: ZonedDateTimeSlots,
  destination: EpochNanoseconds,
  unit: TemporalUnit,
): number {
  if (temporalUnitCategory(unit) === "time") {
    return totalTimeDuration(timeDurationFromEpochDifference(destination, zoned.epochNanoseconds), unit as TimeUnit);
  }
  const origin = toLocalDateTime(zoned, zoned.epochNanoseconds);
  const difference = differenceISODateTime(origin, toLocalDateTime(zoned, destination), unit);
  return totalRelativeDuration(difference, destination, origin, unit);
}

/** DifferenceTemporalZonedDateTime, up to the creation of the duration. */
export function differenceTemporalZonedDateTime(
  operation: "since" | "until",
  zoned: ZonedDateTimeSlots,
  other: ZonedDateTimeSlots,
  options: unknown,
): DurationRecord {
  if (zoned.calendar !== other.calendar) throw rangeError("the calendars differ");
  const settings = getDifferenceSettings(operation, getOptionsObject(options), "datetime", "hour");
  const { largestUnit } = settings;
  if (temporalUnitCategory(largestUnit) === "date" && !timeZoneEquals(zoned.timeZone, other.timeZone)) {
    throw rangeError("a difference in days needs the same time zone");
  }
  if (compareTimeDuration(zoned.epochNanoseconds, other.epochNanoseconds) === 0) return ZERO_DURATION;
  const { date, time } = differenceZonedDateTimeWithRounding(zoned, other.epochNanoseconds, largestUnit, settings);
  // With dates the specification names the hour here, lest the time make days. With a fixed offset it is below a day.
  const difference = temporalDurationFromInternal(date, time, largestUnit);
  return operation === "since" ? negateDuration(difference) : difference;
}
