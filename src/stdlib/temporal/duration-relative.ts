// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8520 — rounding and totals of a duration relative to a date and time, where months and years have a length: the
// difference between two dates and times, RoundRelativeDuration and TotalRelativeDuration.
import { calendarDateAdd, calendarDateUntil } from "./calendar-date.js";
import { type DurationRecord, ZERO_DURATION, createDateDuration, durationSign } from "./duration-record.js";
import { type EpochNanoseconds, getUTCEpochNanoseconds } from "./epoch.js";
import { type ISODate, addDaysToISODate, compareISODate, isoDateTimeWithinLimits } from "./iso-calendar.js";
import { abs, sign, truncate } from "./mathematical.js";
import type { DifferenceSettings } from "./options.js";
import { type RoundingMode, getUnsignedRoundingMode, roundNumberToIncrement, roundsToUpper } from "./rounding.js";
import type { PlainDateTimeSlots } from "./slots.js";
import {
  type TimeDuration,
  add24HourDays,
  addTimeDuration,
  compareTimeDuration,
  nearestQuotient,
  negateTimeDuration,
  roundTimeDurationToUnit,
  timeDurationSign,
  totalTimeDuration,
} from "./time-duration.js";
import { MIDNIGHT, differenceTime } from "./time-record.js";
import {
  type DateUnit,
  SECONDS_PER_DAY,
  type TemporalUnit,
  type TimeUnit,
  UNITS_BY_MAGNITUDE,
  isCalendarUnit,
  largerOfTwoTemporalUnits,
  temporalUnitCategory,
} from "./units.js";

/** An Internal Duration Record: a date part and an exact time. */
export interface InternalDuration {
  readonly date: DurationRecord;
  readonly time: TimeDuration;
}

export interface Rounding {
  readonly roundingIncrement: number;
  readonly smallestUnit: TemporalUnit;
  readonly roundingMode: RoundingMode;
}

const NO_TIME: TimeDuration = { seconds: 0, nanoseconds: 0 };

/** The exact time `duration` after `origin`. */
function epochAfter(origin: PlainDateTimeSlots, duration: DurationRecord): EpochNanoseconds {
  return getUTCEpochNanoseconds(calendarDateAdd(origin.calendar, origin.isoDate, duration, "constrain"), origin.time);
}

/** `date` with `amount` of `unit` and nothing below that unit. */
function withUnit(date: DurationRecord, unit: TemporalUnit, amount: number): DurationRecord {
  const { years, months, weeks } = date;
  if (unit === "year") return createDateDuration(amount, 0, 0, 0);
  if (unit === "month") return createDateDuration(years, amount, 0, 0);
  if (unit === "week") return createDateDuration(years, months, amount, 0);
  return createDateDuration(years, months, weeks, amount);
}

/** The whole units in a date duration. The days count as weeks too, as many as they make after the years and months. */
function wholeUnits(date: DurationRecord, unit: TemporalUnit, origin: PlainDateTimeSlots): number {
  if (unit === "year") return date.years;
  if (unit === "month") return date.months;
  if (unit === "day") return date.days;
  const { calendar, isoDate } = origin;
  const start = calendarDateAdd(calendar, isoDate, withUnit(date, "month", date.months), "constrain");
  return date.weeks + calendarDateUntil(calendar, start, addDaysToISODate(start, date.days), "week").weeks;
}

/**
 * The two neighbouring multiples of the increment, as durations and as exact times. `lower` is nearer to zero.
 * `isShifted` tells that it is one step beyond what the date duration holds, because a day was missing in its month.
 */
interface NudgeWindow {
  readonly lower: number;
  readonly start: DurationRecord;
  readonly end: DurationRecord;
  readonly startEpoch: EpochNanoseconds;
  readonly endEpoch: EpochNanoseconds;
  readonly isShifted: boolean;
}

/** ComputeNudgeWindow for the multiple `lower`. */
function computeNudgeWindow(
  date: DurationRecord,
  origin: PlainDateTimeSlots,
  unit: TemporalUnit,
  lower: number,
  step: number,
  isShifted: boolean,
): NudgeWindow {
  const start = withUnit(date, unit, lower);
  const end = withUnit(date, unit, lower + step);
  return { lower, start, end, startEpoch: epochAfter(origin, start), endEpoch: epochAfter(origin, end), isShifted };
}

/** The first steps of NudgeToCalendarUnit: the window that contains `destination`. */
function findNudgeWindow(
  direction: number,
  date: DurationRecord,
  destination: EpochNanoseconds,
  origin: PlainDateTimeSlots,
  increment: number,
  unit: TemporalUnit,
): NudgeWindow {
  const step = increment * direction;
  const lower = roundNumberToIncrement(wholeUnits(date, unit, origin), increment, "trunc");
  const window = computeNudgeWindow(date, origin, unit, lower, step, false);
  if (compareTimeDuration(destination, window.endEpoch) !== direction) return window;
  return computeNudgeWindow(date, origin, unit, lower + step, step, true);
}

/** A Duration Nudge Result Record. */
interface NudgeResult {
  readonly duration: InternalDuration;
  readonly epoch: EpochNanoseconds;
  readonly didExpand: boolean;
}

/** The part of the window before `destination`, and its whole length, neither negative. */
function progressInWindow(direction: number, window: NudgeWindow, destination: EpochNanoseconds) {
  const start = negateTimeDuration(window.startEpoch);
  const part = addTimeDuration(destination, start);
  const length = addTimeDuration(window.endEpoch, start);
  if (direction < 0) return { part: negateTimeDuration(part), length: negateTimeDuration(length) };
  return { part, length };
}

/** NudgeToCalendarUnit, without the total. */
function nudgeToCalendarUnit(
  direction: number,
  date: DurationRecord,
  destination: EpochNanoseconds,
  origin: PlainDateTimeSlots,
  rounding: Rounding,
): NudgeResult {
  const { roundingIncrement: increment, smallestUnit, roundingMode } = rounding;
  const window = findNudgeWindow(direction, date, destination, origin, increment, smallestUnit);
  const { part, length } = progressInWindow(direction, window, destination);
  const rest = addTimeDuration(length, negateTimeDuration(part));
  const isOdd = (abs(window.lower) / increment) % 2 === 1;
  const mode = getUnsignedRoundingMode(roundingMode, direction < 0);
  const isUp =
    timeDurationSign(rest) === 0 ||
    (timeDurationSign(part) !== 0 && roundsToUpper(compareTimeDuration(part, rest), isOdd, mode));
  if (isUp) return { duration: { date: window.end, time: NO_TIME }, epoch: window.endEpoch, didExpand: true };
  return { duration: { date: window.start, time: NO_TIME }, epoch: window.startEpoch, didExpand: window.isShifted };
}

/** NudgeToDayOrTime. */
function nudgeToDayOrTime(
  duration: InternalDuration,
  destination: EpochNanoseconds,
  largestUnit: TemporalUnit,
  rounding: Rounding,
): NudgeResult {
  const { roundingIncrement: increment, smallestUnit, roundingMode } = rounding;
  const time = add24HourDays(duration.time, duration.date.days);
  const rounded = roundTimeDurationToUnit(time, increment, smallestUnit as TimeUnit | "day", roundingMode);
  const roundedDays = truncate(rounded.seconds / SECONDS_PER_DAY);
  const days = temporalUnitCategory(largestUnit) === "date" ? roundedDays : 0;
  return {
    duration: { date: withUnit(duration.date, "day", days), time: add24HourDays(rounded, -days) },
    epoch: addTimeDuration(destination, addTimeDuration(rounded, negateTimeDuration(time))),
    didExpand: sign(roundedDays - truncate(time.seconds / SECONDS_PER_DAY)) === timeDurationSign(time),
  };
}

/** BubbleRelativeDuration: carries into the units above `smallestUnit` what rounding has made whole. */
function bubbleRelativeDuration(
  direction: number,
  nudged: NudgeResult,
  origin: PlainDateTimeSlots,
  largestUnit: TemporalUnit,
  smallestUnit: TemporalUnit,
): InternalDuration {
  let duration = nudged.duration;
  const last = UNITS_BY_MAGNITUDE.indexOf(largestUnit);
  for (let index = UNITS_BY_MAGNITUDE.indexOf(smallestUnit) - 1; index >= last; index--) {
    const unit = UNITS_BY_MAGNITUDE[index]!;
    if (unit === "week" && largestUnit !== "week") continue;
    const { date } = duration;
    const amount = unit === "year" ? date.years : unit === "month" ? date.months : date.weeks;
    const end = withUnit(date, unit, amount + direction);
    if (compareTimeDuration(nudged.epoch, epochAfter(origin, end)) === -direction) break;
    duration = { date: end, time: NO_TIME };
  }
  return duration;
}

/** InternalDurationSign. */
function internalDurationSign(duration: InternalDuration): number {
  return durationSign(duration.date) || timeDurationSign(duration.time);
}

/** RoundRelativeDuration for the duration from `origin` to the exact time `destination`. */
export function roundRelativeDuration(
  duration: InternalDuration,
  destination: EpochNanoseconds,
  origin: PlainDateTimeSlots,
  largestUnit: TemporalUnit,
  rounding: Rounding,
): InternalDuration {
  const { smallestUnit } = rounding;
  const direction = internalDurationSign(duration) < 0 ? -1 : 1;
  const nudged = isCalendarUnit(smallestUnit)
    ? nudgeToCalendarUnit(direction, duration.date, destination, origin, rounding)
    : nudgeToDayOrTime(duration, destination, largestUnit, rounding);
  if (!nudged.didExpand || smallestUnit === "week") return nudged.duration;
  const startUnit = largerOfTwoTemporalUnits(smallestUnit, "day");
  return bubbleRelativeDuration(direction, nudged, origin, largestUnit, startUnit);
}

/** CalendarDateUntil, then RoundRelativeDuration unless every whole `finestUnit` counts. */
export function differenceISODateWithRounding(
  calendar: string,
  one: ISODate,
  two: ISODate,
  finestUnit: DateUnit,
  settings: DifferenceSettings,
): DurationRecord {
  const { largestUnit, smallestUnit, roundingIncrement } = settings;
  const date = calendarDateUntil(calendar, one, two, largestUnit);
  if (compareISODate(one, two) === 0 || (smallestUnit === finestUnit && roundingIncrement === 1)) return date;
  const origin = { isoDate: one, time: MIDNIGHT, calendar };
  const destination = getUTCEpochNanoseconds(two, MIDNIGHT);
  return roundRelativeDuration({ date, time: NO_TIME }, destination, origin, largestUnit, settings).date;
}

/** DifferenceISODateTime. */
function differenceISODateTime(
  one: PlainDateTimeSlots,
  two: PlainDateTimeSlots,
  largestUnit: TemporalUnit,
): InternalDuration {
  const difference = differenceTime(one.time, two.time);
  const timeSign = timeDurationSign(difference);
  const isAgainstDates = timeSign !== 0 && timeSign === compareISODate(one.isoDate, two.isoDate);
  const shift = isAgainstDates ? timeSign : 0;
  const dateLargestUnit = largerOfTwoTemporalUnits("day", largestUnit);
  const target = addDaysToISODate(two.isoDate, shift);
  const date = calendarDateUntil(one.calendar, one.isoDate, target, dateLargestUnit);
  const time = add24HourDays(difference, -shift);
  if (largestUnit === dateLargestUnit) return { date, time };
  return { date: withUnit(date, "day", 0), time: add24HourDays(time, date.days) };
}

/** CompareISODateTime, only as the question whether the two are equal. */
function isSameDateTime(one: PlainDateTimeSlots, two: PlainDateTimeSlots): boolean {
  return compareISODate(one.isoDate, two.isoDate) === 0 && timeDurationSign(differenceTime(one.time, two.time)) === 0;
}

function requireWithinLimits(dateTime: PlainDateTimeSlots): void {
  if (!isoDateTimeWithinLimits(dateTime.isoDate, dateTime.time)) throw new RangeError("date and time are out of range");
}

/** DifferencePlainDateTimeWithRounding. */
export function differencePlainDateTimeWithRounding(
  one: PlainDateTimeSlots,
  two: PlainDateTimeSlots,
  largestUnit: TemporalUnit,
  rounding: Rounding,
): InternalDuration {
  if (isSameDateTime(one, two)) return { date: ZERO_DURATION, time: NO_TIME };
  requireWithinLimits(one);
  requireWithinLimits(two);
  const difference = differenceISODateTime(one, two, largestUnit);
  if (rounding.smallestUnit === "nanosecond" && rounding.roundingIncrement === 1) return difference;
  const destination = getUTCEpochNanoseconds(two.isoDate, two.time);
  return roundRelativeDuration(difference, destination, one, largestUnit, rounding);
}

/** The total that NudgeToCalendarUnit gives for an increment of 1. */
function totalCalendarUnits(
  duration: InternalDuration,
  destination: EpochNanoseconds,
  origin: PlainDateTimeSlots,
  unit: TemporalUnit,
): number {
  const direction = internalDurationSign(duration) < 0 ? -1 : 1;
  const window = findNudgeWindow(direction, duration.date, destination, origin, 1, unit);
  const { part, length } = progressInWindow(direction, window, destination);
  if (compareTimeDuration(part, length) === 0) return window.lower + direction;
  return direction * nearestQuotient(abs(window.lower), part, length);
}

/** DifferencePlainDateTimeWithTotal, with TotalRelativeDuration in it. */
export function differencePlainDateTimeWithTotal(
  one: PlainDateTimeSlots,
  two: PlainDateTimeSlots,
  unit: TemporalUnit,
): number {
  if (isSameDateTime(one, two)) return 0;
  requireWithinLimits(one);
  requireWithinLimits(two);
  const difference = differenceISODateTime(one, two, unit);
  if (isCalendarUnit(unit)) {
    return totalCalendarUnits(difference, getUTCEpochNanoseconds(two.isoDate, two.time), one, unit);
  }
  return totalTimeDuration(add24HourDays(difference.time, difference.date.days), unit as TimeUnit | "day");
}
