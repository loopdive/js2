// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8516 — Temporal.Duration.
import { isObject, toIntegerIfIntegral } from "./abstract-ops.js";
import { constructors, createTemporalDuration } from "./create.js";
import { temporalDurationFromInternal } from "./duration-balance.js";
import { temporalDurationToString } from "./duration-format.js";
import {
  type DurationRecord,
  defaultTemporalLargestUnit,
  durationSign,
  negateDuration,
  requireValidDuration,
  toDurationRecord,
  toTemporalDurationRecord,
} from "./duration-record.js";
import { addDurations, compareDurations, roundDuration, totalDuration } from "./duration-round.js";
import { getSlots, rangeError, setSlots, typeError } from "./intrinsics.js";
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
  const duration = getSlots(durationSlots, value);
  if (duration === undefined) throw typeError("receiver is not a Temporal.Duration");
  return duration;
}

/** The steps of Temporal.Duration.prototype.toString that follow the options, when they ask for rounding. */
function roundToPrecision(duration: DurationRecord, increment: number, unit: TimeUnit, mode: RoundingMode) {
  const time = roundTimeDuration(timeDurationFromComponents(duration), increment, unit, mode);
  const largestUnit = largerOfTwoTemporalUnits(defaultTemporalLargestUnit(duration), "second");
  return requireValidDuration(temporalDurationFromInternal(duration, time, largestUnit));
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
    setSlots(durationSlots, this, requireValidDuration(duration));
  }

  static from(item: unknown): Duration {
    return createTemporalDuration(toTemporalDurationRecord(item));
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
    if (!isObject(temporalDurationLike)) throw typeError("expected an object with duration properties");
    return createTemporalDuration(toDurationRecord(temporalDurationLike, duration));
  }

  negated(): Duration {
    return createTemporalDuration(negateDuration(requireDuration(this)));
  }

  abs(): Duration {
    const duration = requireDuration(this);
    return createTemporalDuration(durationSign(duration) < 0 ? negateDuration(duration) : duration);
  }

  add(other: unknown): Duration {
    const duration = requireDuration(this);
    return createTemporalDuration(addDurations(duration, toTemporalDurationRecord(other)));
  }

  subtract(other: unknown): Duration {
    const duration = requireDuration(this);
    return createTemporalDuration(addDurations(duration, negateDuration(toTemporalDurationRecord(other))));
  }

  round(roundTo: unknown): Duration {
    return createTemporalDuration(roundDuration(requireDuration(this), roundTo));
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
    if (precision === MINUTE_PRECISION) throw rangeError("smallestUnit must not be minute");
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
    throw typeError("use compare() to compare Temporal.Duration");
  }
}

constructors.Duration = Duration;
