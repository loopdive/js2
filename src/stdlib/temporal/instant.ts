// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8504 — Temporal.Instant.
import { isObject, toIntegerIfIntegral, toPrimitive } from "./abstract-ops.js";
import { Duration, createTemporalDuration, toTemporalDurationRecord } from "./duration.js";
import { balanceTimeDifference } from "./duration-balance.js";
import { defaultTemporalLargestUnit } from "./duration-record.js";
import {
  type EpochNanoseconds,
  addInstant,
  epochMillisecondsToNanoseconds,
  epochNanosecondsToBigInt,
  epochNanosecondsToMilliseconds,
  getOffsetEpochNanoseconds,
  roundTemporalInstant,
  timeDurationFromEpochDifference,
  toEpochNanoseconds,
} from "./epoch.js";
import { AUTO_PRECISION, type SecondsPrecision, isoDateTimeToString } from "./iso-format.js";
import { parseTemporalInstantString } from "./iso-parse.js";
import {
  getOptionsObject,
  getRoundingModeOption,
  getTemporalFractionalSecondDigitsOption,
  getTemporalUnitValuedOption,
  getTimeRoundSettings,
  resolveSecondsStringPrecision,
  validateTemporalRoundingIncrement,
} from "./options.js";
import { instantSlots, zonedDateTimeSlots } from "./slots.js";
import {
  type TimeDuration,
  compareTimeDuration,
  negateTimeDuration,
  timeDurationFromComponents,
} from "./time-duration.js";
import {
  formatOffsetTimeZoneIdentifier,
  getISODateTimeFor,
  getOffsetNanosecondsFor,
  toTemporalTimeZoneIdentifier,
} from "./time-zone.js";
import { NANOSECONDS_PER_DAY, nanosecondsPerUnit, temporalUnitCategory } from "./units.js";
import { ZonedDateTime, createTemporalZonedDateTime } from "./zoned-date-time.js";

/** RequireInternalSlot(value, [[InitializedTemporalInstant]]), answering the slot [[EpochNanoseconds]]. */
function requireInstant(value: object): EpochNanoseconds {
  const epoch = instantSlots.get(value);
  if (epoch === undefined) throw new TypeError("receiver is not a Temporal.Instant");
  return epoch;
}

/** ToTemporalInstant, up to the creation of the object. */
function toTemporalInstant(item: unknown): EpochNanoseconds {
  if (isObject(item)) {
    const epoch = instantSlots.get(item);
    if (epoch !== undefined) return epoch;
    const zoned = zonedDateTimeSlots.get(item);
    if (zoned !== undefined) return zoned.epochNanoseconds;
  }
  const text = toPrimitive(item, "string");
  if (typeof text !== "string") throw new TypeError("expected an instant or a string");
  const { date, time, offsetNanoseconds } = parseTemporalInstantString(text);
  return getOffsetEpochNanoseconds(date, time, offsetNanoseconds);
}

/** The duration that AddDurationToInstant adds: a day has no fixed length here, so no date unit is allowed. */
function toInstantOffset(temporalDurationLike: unknown): TimeDuration {
  const duration = toTemporalDurationRecord(temporalDurationLike);
  if (temporalUnitCategory(defaultTemporalLargestUnit(duration)) === "date")
    throw new RangeError("an instant takes no years, months, weeks or days");
  return timeDurationFromComponents(duration);
}

/** TemporalInstantToString. `timeZone` is undefined for the form that ends with "Z". */
function temporalInstantToString(
  epoch: EpochNanoseconds,
  timeZone: string | undefined,
  precision: SecondsPrecision,
): string {
  const { isoDate, time } = getISODateTimeFor(timeZone === undefined ? "UTC" : timeZone, epoch);
  const text = isoDateTimeToString(isoDate, time, precision);
  if (timeZone === undefined) return text + "Z";
  return text + formatOffsetTimeZoneIdentifier(getOffsetNanosecondsFor(timeZone));
}

/** CreateTemporalInstant for a valid exact time. */
function createTemporalInstant(newTarget: typeof Instant, epoch: EpochNanoseconds): Instant {
  const object = Object.create(newTarget.prototype);
  instantSlots.set(object, epoch);
  return object;
}

export class Instant {
  constructor(epochNanoseconds: unknown) {
    instantSlots.set(this, toEpochNanoseconds(epochNanoseconds));
  }

  static from(item: unknown): Instant {
    return createTemporalInstant(Instant, toTemporalInstant(item));
  }

  static fromEpochMilliseconds(epochMilliseconds: unknown): Instant {
    return createTemporalInstant(Instant, epochMillisecondsToNanoseconds(toIntegerIfIntegral(epochMilliseconds)));
  }

  static fromEpochNanoseconds(epochNanoseconds: unknown): Instant {
    return createTemporalInstant(Instant, toEpochNanoseconds(epochNanoseconds));
  }

  static compare(one: unknown, two: unknown): number {
    const oneEpoch = toTemporalInstant(one);
    return compareTimeDuration(oneEpoch, toTemporalInstant(two));
  }

  get epochMilliseconds(): number {
    return epochNanosecondsToMilliseconds(requireInstant(this));
  }

  get epochNanoseconds(): bigint {
    return epochNanosecondsToBigInt(requireInstant(this));
  }

  add(temporalDurationLike: unknown): Instant {
    const epoch = requireInstant(this);
    return createTemporalInstant(Instant, addInstant(epoch, toInstantOffset(temporalDurationLike)));
  }

  subtract(temporalDurationLike: unknown): Instant {
    const epoch = requireInstant(this);
    const offset = negateTimeDuration(toInstantOffset(temporalDurationLike));
    return createTemporalInstant(Instant, addInstant(epoch, offset));
  }

  until(other: unknown, options: unknown = undefined): Duration {
    const epoch = requireInstant(this);
    const difference = timeDurationFromEpochDifference(toTemporalInstant(other), epoch);
    return createTemporalDuration(Duration, balanceTimeDifference("until", difference, options, "second"));
  }

  since(other: unknown, options: unknown = undefined): Duration {
    const epoch = requireInstant(this);
    const difference = timeDurationFromEpochDifference(toTemporalInstant(other), epoch);
    return createTemporalDuration(Duration, balanceTimeDifference("since", difference, options, "second"));
  }

  round(roundTo: unknown): Instant {
    const epoch = requireInstant(this);
    const { smallestUnit, roundingMode, roundingIncrement } = getTimeRoundSettings(roundTo);
    validateTemporalRoundingIncrement(roundingIncrement, NANOSECONDS_PER_DAY / nanosecondsPerUnit(smallestUnit), true);
    return createTemporalInstant(Instant, roundTemporalInstant(epoch, roundingIncrement, smallestUnit, roundingMode));
  }

  equals(other: unknown): boolean {
    const epoch = requireInstant(this);
    return compareTimeDuration(epoch, toTemporalInstant(other)) === 0;
  }

  toString(options: unknown = undefined): string {
    const epoch = requireInstant(this);
    const resolved = getOptionsObject(options);
    const digits = getTemporalFractionalSecondDigitsOption(resolved);
    const roundingMode = getRoundingModeOption(resolved, "trunc");
    const smallestOption = getTemporalUnitValuedOption(resolved, "smallestUnit");
    const timeZoneOption = resolved.timeZone;
    const { precision, unit, increment } = resolveSecondsStringPrecision(smallestOption, digits);
    const timeZone = timeZoneOption === undefined ? undefined : toTemporalTimeZoneIdentifier(timeZoneOption);
    return temporalInstantToString(roundTemporalInstant(epoch, increment, unit, roundingMode), timeZone, precision);
  }

  toLocaleString(): string {
    return temporalInstantToString(requireInstant(this), undefined, AUTO_PRECISION);
  }

  toJSON(): string {
    return temporalInstantToString(requireInstant(this), undefined, AUTO_PRECISION);
  }

  valueOf(): never {
    throw new TypeError("use compare() or equals() to compare Temporal.Instant");
  }

  toZonedDateTimeISO(timeZone: unknown): ZonedDateTime {
    const epoch = requireInstant(this);
    return createTemporalZonedDateTime(ZonedDateTime, epoch, toTemporalTimeZoneIdentifier(timeZone), "iso8601");
  }
}
