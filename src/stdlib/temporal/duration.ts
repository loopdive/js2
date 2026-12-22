// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8516 — Temporal.Duration, without the option `relativeTo` (see duration-round.ts).
import { isObject, toIntegerIfIntegral } from "./abstract-ops.js";
import { parseTemporalDurationString } from "./duration-parse.js";
import { temporalDurationFromInternal } from "./duration-balance.js";
import { temporalDurationToString } from "./duration-format.js";
import {
  type DurationRecord,
  ZERO_DURATION,
  defaultTemporalLargestUnit,
  durationSign,
  negateDuration,
  requireValidDuration,
  toDurationRecord,
} from "./duration-record.js";
import { addDurations, compareDurations, roundDuration, totalDuration } from "./duration-round.js";
import { AUTO_PRECISION, MINUTE_PRECISION } from "./iso-format.js";
import {
  getOptionsObject,
  getRoundingModeOption,
  getTemporalFractionalSecondDigitsOption,
  getTemporalUnitValuedOption,
  resolveSecondsStringPrecision,
} from "./options.js";
import type { RoundingMode } from "./rounding.js";
import { durationSlots } from "./slots.js";
import { roundTimeDuration, timeDurationFromComponents } from "./time-duration.js";
import { type TimeUnit, largerOfTwoTemporalUnits } from "./units.js";

/** RequireInternalSlot(value, [[InitializedTemporalDuration]]). */
function requireDuration(value: object): DurationRecord {
  const duration = durationSlots.get(value);
  if (duration === undefined) throw new TypeError("receiver is not a Temporal.Duration");
  return duration;
}

/** ToTemporalDuration, up to the creation of the object. The result is a valid duration. */
export function toTemporalDurationRecord(item: unknown): DurationRecord {
  if (isObject(item)) {
    const slots = durationSlots.get(item);
    return slots === undefined ? requireValidDuration(toDurationRecord(item, ZERO_DURATION)) : slots;
  }
  if (typeof item !== "string") throw new TypeError("expected a duration, an object or a string");
  return requireValidDuration(parseTemporalDurationString(item));
}

/** The steps of Temporal.Duration.prototype.toString that follow the options, when they ask for rounding. */
function roundToPrecision(duration: DurationRecord, increment: number, unit: TimeUnit, mode: RoundingMode) {
  const time = roundTimeDuration(timeDurationFromComponents(duration), increment, unit, mode);
  const largestUnit = largerOfTwoTemporalUnits(defaultTemporalLargestUnit(duration), "second");
  return requireValidDuration(temporalDurationFromInternal(duration, time, largestUnit));
}

/** CreateTemporalDuration. `newTarget` is a parameter because the Prepared path refuses a hoisted read of a class (#7842). */
export function createTemporalDuration(newTarget: typeof Duration, duration: DurationRecord): Duration {
  return new newTarget(
    duration.years,
    duration.months,
    duration.weeks,
    duration.days,
    duration.hours,
    duration.minutes,
    duration.seconds,
    duration.milliseconds,
    duration.microseconds,
    duration.nanoseconds,
  );
}

export class Duration {
  constructor(
    years: unknown = 0,
    months: unknown = 0,
    weeks: unknown = 0,
    days: unknown = 0,
    hours: unknown = 0,
    minutes: unknown = 0,
    seconds: unknown = 0,
    milliseconds: unknown = 0,
    microseconds: unknown = 0,
    nanoseconds: unknown = 0,
  ) {
    const duration = {
      years: toIntegerIfIntegral(years),
      months: toIntegerIfIntegral(months),
      weeks: toIntegerIfIntegral(weeks),
      days: toIntegerIfIntegral(days),
      hours: toIntegerIfIntegral(hours),
      minutes: toIntegerIfIntegral(minutes),
      seconds: toIntegerIfIntegral(seconds),
      milliseconds: toIntegerIfIntegral(milliseconds),
      microseconds: toIntegerIfIntegral(microseconds),
      nanoseconds: toIntegerIfIntegral(nanoseconds),
    };
    durationSlots.set(this, requireValidDuration(duration));
  }

  static from(item: unknown): Duration {
    return createTemporalDuration(Duration, toTemporalDurationRecord(item));
  }

  static compare(one: unknown, two: unknown, options: unknown = undefined): number {
    const oneDuration = toTemporalDurationRecord(one);
    return compareDurations(oneDuration, toTemporalDurationRecord(two), getOptionsObject(options));
  }

  get years(): number {
    return requireDuration(this).years;
  }

  get months(): number {
    return requireDuration(this).months;
  }

  get weeks(): number {
    return requireDuration(this).weeks;
  }

  get days(): number {
    return requireDuration(this).days;
  }

  get hours(): number {
    return requireDuration(this).hours;
  }

  get minutes(): number {
    return requireDuration(this).minutes;
  }

  get seconds(): number {
    return requireDuration(this).seconds;
  }

  get milliseconds(): number {
    return requireDuration(this).milliseconds;
  }

  get microseconds(): number {
    return requireDuration(this).microseconds;
  }

  get nanoseconds(): number {
    return requireDuration(this).nanoseconds;
  }

  get sign(): number {
    return durationSign(requireDuration(this));
  }

  get blank(): boolean {
    return durationSign(requireDuration(this)) === 0;
  }

  with(temporalDurationLike: unknown): Duration {
    const duration = requireDuration(this);
    if (!isObject(temporalDurationLike)) throw new TypeError("expected an object with duration properties");
    return createTemporalDuration(Duration, toDurationRecord(temporalDurationLike, duration));
  }

  negated(): Duration {
    return createTemporalDuration(Duration, negateDuration(requireDuration(this)));
  }

  abs(): Duration {
    const duration = requireDuration(this);
    return createTemporalDuration(Duration, durationSign(duration) < 0 ? negateDuration(duration) : duration);
  }

  add(other: unknown): Duration {
    const duration = requireDuration(this);
    return createTemporalDuration(Duration, addDurations(duration, toTemporalDurationRecord(other)));
  }

  subtract(other: unknown): Duration {
    const duration = requireDuration(this);
    return createTemporalDuration(Duration, addDurations(duration, negateDuration(toTemporalDurationRecord(other))));
  }

  round(roundTo: unknown): Duration {
    return createTemporalDuration(Duration, roundDuration(requireDuration(this), roundTo));
  }

  total(totalOf: unknown): number {
    return totalDuration(requireDuration(this), totalOf);
  }

  toString(options: unknown = undefined): string {
    const duration = requireDuration(this);
    const resolved = getOptionsObject(options);
    const digits = getTemporalFractionalSecondDigitsOption(resolved);
    const roundingMode = getRoundingModeOption(resolved, "trunc");
    const smallestOption = getTemporalUnitValuedOption(resolved, "smallestUnit");
    const { precision, unit, increment } = resolveSecondsStringPrecision(smallestOption, digits);
    if (precision === MINUTE_PRECISION) throw new RangeError("smallestUnit must not be minute");
    if (unit === "nanosecond" && increment === 1) return temporalDurationToString(duration, precision);
    return temporalDurationToString(roundToPrecision(duration, increment, unit, roundingMode), precision);
  }

  toJSON(): string {
    return temporalDurationToString(requireDuration(this), AUTO_PRECISION);
  }

  toLocaleString(): string {
    return temporalDurationToString(requireDuration(this), AUTO_PRECISION);
  }

  valueOf(): never {
    throw new TypeError("use compare() to compare Temporal.Duration");
  }
}
