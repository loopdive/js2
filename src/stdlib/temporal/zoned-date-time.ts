// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8527 — Temporal.ZonedDateTime.
import { isPartialTemporalObject } from "./abstract-ops.js";
import {
  DATE_TIME_AND_OFFSET_FIELDS,
  createCalendarFields,
  interpretTemporalDateTimeFields,
  mergeCalendarFields,
  toDateFields,
} from "./calendar-fields.js";
import {
  dateOf,
  dayOfWeekOf,
  dayOfYearOf,
  daysInMonthOf,
  daysInYearOf,
  eraOf,
  eraYearOf,
  inLeapYearOf,
  monthCodeOf,
  monthsInYearOf,
  weekOfYearOf,
  yearOfWeekOf,
} from "./calendar-getters.js";
import { toConstructorCalendar, toTemporalCalendarIdentifier } from "./calendar-id.js";
import {
  constructors,
  createTemporalDate,
  createTemporalDateTime,
  createTemporalDuration,
  createTemporalInstant,
  createTemporalTime,
  createTemporalZonedDateTime,
} from "./create.js";
import type { Duration } from "./duration.js";
import { negateDuration, toTemporalDurationRecord } from "./duration-record.js";
import {
  type EpochNanoseconds,
  addInstant,
  epochNanosecondsToBigInt,
  epochNanosecondsToMilliseconds,
  roundTemporalInstant,
  timeDurationFromEpochDifference,
  toEpochNanoseconds,
} from "./epoch.js";
import { getOptionsObject } from "../shared/get-option.js";
import type { Instant } from "./instant.js";
import { requireSlots, setSlots, typeError } from "../shared/intrinsics.js";
import { addDaysToISODate } from "./iso-calendar.js";
import { roundISODateTime } from "./iso-date-time.js";
import { AUTO_PRECISION } from "./iso-format.js";
import { min } from "../shared/mathematical.js";
import { monthCodeToString } from "./month-code.js";
import {
  type RoundSettings,
  getDateTimeRoundSettings,
  getDirectionOption,
  getRoundingModeOption,
  getTemporalFractionalSecondDigitsOption,
  getTemporalOverflowOption,
  getTemporalShowCalendarNameOption,
  getTemporalShowOffsetOption,
  getTemporalShowTimeZoneNameOption,
  getTemporalUnitValuedOption,
  resolveSecondsStringPrecision,
} from "./options.js";
import type { PlainDate } from "./plain-date.js";
import type { PlainDateTime } from "./plain-date-time.js";
import type { PlainTime } from "./plain-time.js";
import { type RoundingMode, roundNumberToIncrement } from "./rounding.js";
import { type PlainDateTimeSlots, type ZonedDateTimeSlots, zonedDateTimeSlots } from "./slots.js";
import { type TimeDuration, compareTimeDuration, totalTimeDuration } from "./time-duration.js";
import {
  type OffsetRules,
  formatOffset,
  getEpochNanosecondsFor,
  getISODateTimeFor,
  getOffsetNanosecondsFor,
  getStartOfDay,
  getTimeZoneTransition,
  interpretISODateTimeOffset,
  timeZoneEquals,
  toConstructorTimeZone,
  toPrimaryTimeZone,
  toTemporalTimeZoneIdentifier,
} from "./time-zone.js";
import { toTemporalTime } from "./to-temporal-time.js";
import { getZonedDateTimeOptions, toTemporalZonedDateTime } from "./to-temporal-zoned-date-time.js";
import type { TimeUnit } from "./units.js";
import { addZonedDateTime, differenceTemporalZonedDateTime } from "./zoned-arithmetic.js";
import { SHOW_EVERYTHING, temporalZonedDateTimeToString } from "./zoned-format.js";

/** RequireInternalSlot(value, [[InitializedTemporalZonedDateTime]]). */
function requireZonedDateTime(value: object): ZonedDateTimeSlots {
  return requireSlots(zonedDateTimeSlots, value, "Temporal.ZonedDateTime");
}

/** The date and time of the time zone, in the calendar of `zoned`. */
function getLocalDateTime({ epochNanoseconds, timeZone, calendar }: ZonedDateTimeSlots): PlainDateTimeSlots {
  const { isoDate, time } = getISODateTimeFor(timeZone, epochNanoseconds);
  return { isoDate, time, calendar };
}

function getOffset({ epochNanoseconds, timeZone }: ZonedDateTimeSlots): number {
  return getOffsetNanosecondsFor(timeZone, epochNanoseconds);
}

/** The receiver with another exact time. */
function createWithEpoch(zoned: ZonedDateTimeSlots, epochNanoseconds: EpochNanoseconds): ZonedDateTime {
  return createTemporalZonedDateTime({ epochNanoseconds, timeZone: zoned.timeZone, calendar: zoned.calendar });
}

/** The start of the local day of `zoned`, and the length of that day. */
function getLocalDay(zoned: ZonedDateTimeSlots): { readonly start: EpochNanoseconds; readonly length: TimeDuration } {
  const { isoDate } = getLocalDateTime(zoned);
  const start = getStartOfDay(zoned.timeZone, isoDate);
  const end = getStartOfDay(zoned.timeZone, addDaysToISODate(isoDate, 1));
  return { start, length: timeDurationFromEpochDifference(end, start) };
}

/** The start of the local day or that of the next one. */
function roundToDay(zoned: ZonedDateTimeSlots, roundingMode: RoundingMode): EpochNanoseconds {
  const { start, length } = getLocalDay(zoned);
  const progress = timeDurationFromEpochDifference(zoned.epochNanoseconds, start);
  const dayNanoseconds = length.seconds * 1e9;
  // Where the clock goes back over midnight, a date goes on after the next one has begun.
  const passed = min(progress.seconds * 1e9 + progress.nanoseconds, dayNanoseconds - 1);
  const rounded = roundNumberToIncrement(passed, dayNanoseconds, roundingMode);
  return rounded === 0 ? start : addInstant(start, length);
}

/** The exact time that Temporal.ZonedDateTime.prototype.round computes. */
function roundZonedDateTime(zoned: ZonedDateTimeSlots, settings: RoundSettings<TimeUnit | "day">): EpochNanoseconds {
  const { epochNanoseconds, timeZone } = zoned;
  const { smallestUnit, roundingIncrement, roundingMode } = settings;
  if (smallestUnit === "nanosecond" && roundingIncrement === 1) return epochNanoseconds;
  if (smallestUnit === "day") return roundToDay(zoned, roundingMode);
  const { isoDate, time } = getISODateTimeFor(timeZone, epochNanoseconds);
  const rounded = roundISODateTime(isoDate, time, roundingIncrement, smallestUnit, roundingMode);
  const offsetNanoseconds = getOffsetNanosecondsFor(timeZone, epochNanoseconds);
  const clock = { time: rounded.time, offsetNanoseconds, isToTheMinute: false };
  const rules: OffsetRules = { disambiguation: "compatible", offsetOption: "prefer" };
  return interpretISODateTimeOffset(rounded.isoDate, clock, timeZone, rules);
}

export class ZonedDateTime {
  constructor(epochNanoseconds: unknown, timeZone: unknown, calendar: unknown = undefined) {
    setSlots(zonedDateTimeSlots, this, {
      epochNanoseconds: toEpochNanoseconds(epochNanoseconds),
      timeZone: toConstructorTimeZone(timeZone),
      calendar: toConstructorCalendar(calendar),
    });
  }

  static from(item: unknown, options: unknown = undefined): ZonedDateTime {
    return createTemporalZonedDateTime(toTemporalZonedDateTime(item, options));
  }

  static compare(one: unknown, two: unknown): number {
    const { epochNanoseconds } = toTemporalZonedDateTime(one, undefined);
    return compareTimeDuration(epochNanoseconds, toTemporalZonedDateTime(two, undefined).epochNanoseconds);
  }

  get calendarId(): string {
    return requireZonedDateTime(this).calendar;
  }

  get timeZoneId(): string {
    return requireZonedDateTime(this).timeZone;
  }

  get era(): string | undefined {
    return eraOf(getLocalDateTime(requireZonedDateTime(this)));
  }

  get eraYear(): number | undefined {
    return eraYearOf(getLocalDateTime(requireZonedDateTime(this)));
  }

  get year(): number {
    return dateOf(getLocalDateTime(requireZonedDateTime(this))).year;
  }

  get month(): number {
    return dateOf(getLocalDateTime(requireZonedDateTime(this))).month;
  }

  get monthCode(): string {
    return monthCodeToString(monthCodeOf(getLocalDateTime(requireZonedDateTime(this))));
  }

  get day(): number {
    return dateOf(getLocalDateTime(requireZonedDateTime(this))).day;
  }

  get hour(): number {
    return getLocalDateTime(requireZonedDateTime(this)).time.hour;
  }

  get minute(): number {
    return getLocalDateTime(requireZonedDateTime(this)).time.minute;
  }

  get second(): number {
    return getLocalDateTime(requireZonedDateTime(this)).time.second;
  }

  get millisecond(): number {
    return getLocalDateTime(requireZonedDateTime(this)).time.millisecond;
  }

  get microsecond(): number {
    return getLocalDateTime(requireZonedDateTime(this)).time.microsecond;
  }

  get nanosecond(): number {
    return getLocalDateTime(requireZonedDateTime(this)).time.nanosecond;
  }

  get epochMilliseconds(): number {
    return epochNanosecondsToMilliseconds(requireZonedDateTime(this).epochNanoseconds);
  }

  get epochNanoseconds(): bigint {
    return epochNanosecondsToBigInt(requireZonedDateTime(this).epochNanoseconds);
  }

  get dayOfWeek(): number {
    return dayOfWeekOf(getLocalDateTime(requireZonedDateTime(this)));
  }

  get dayOfYear(): number {
    return dayOfYearOf(getLocalDateTime(requireZonedDateTime(this)));
  }

  get weekOfYear(): number | undefined {
    return weekOfYearOf(getLocalDateTime(requireZonedDateTime(this)));
  }

  get yearOfWeek(): number | undefined {
    return yearOfWeekOf(getLocalDateTime(requireZonedDateTime(this)));
  }

  get hoursInDay(): number {
    return totalTimeDuration(getLocalDay(requireZonedDateTime(this)).length, "hour");
  }

  get daysInWeek(): number {
    requireZonedDateTime(this);
    return 7;
  }

  get daysInMonth(): number {
    return daysInMonthOf(getLocalDateTime(requireZonedDateTime(this)));
  }

  get daysInYear(): number {
    return daysInYearOf(getLocalDateTime(requireZonedDateTime(this)));
  }

  get monthsInYear(): number {
    return monthsInYearOf(getLocalDateTime(requireZonedDateTime(this)));
  }

  get inLeapYear(): boolean {
    return inLeapYearOf(getLocalDateTime(requireZonedDateTime(this)));
  }

  get offsetNanoseconds(): number {
    return getOffset(requireZonedDateTime(this));
  }

  get offset(): string {
    return formatOffset(getOffset(requireZonedDateTime(this)));
  }

  with(temporalZonedDateTimeLike: unknown, options: unknown = undefined): ZonedDateTime {
    const zoned = requireZonedDateTime(this);
    if (!isPartialTemporalObject(temporalZonedDateTimeLike)) {
      throw typeError("expected an object with date or time properties and neither calendar nor timeZone");
    }
    const local = getLocalDateTime(zoned);
    const ownFields = createCalendarFields(toDateFields(local, "date"), local.time, getOffset(zoned));
    const fields = mergeCalendarFields(
      zoned.calendar,
      ownFields,
      temporalZonedDateTimeLike,
      DATE_TIME_AND_OFFSET_FIELDS,
    );
    const rules = getZonedDateTimeOptions(options, "prefer");
    const { isoDate, time } = interpretTemporalDateTimeFields(zoned.calendar, fields, rules.overflow);
    const clock = { time, offsetNanoseconds: fields.offset, isToTheMinute: false };
    return createWithEpoch(zoned, interpretISODateTimeOffset(isoDate, clock, zoned.timeZone, rules));
  }

  withPlainTime(plainTimeLike: unknown = undefined): ZonedDateTime {
    const zoned = requireZonedDateTime(this);
    const { isoDate } = getLocalDateTime(zoned);
    if (plainTimeLike === undefined) return createWithEpoch(zoned, getStartOfDay(zoned.timeZone, isoDate));
    const time = toTemporalTime(plainTimeLike, undefined);
    return createWithEpoch(zoned, getEpochNanosecondsFor(zoned.timeZone, isoDate, time));
  }

  withTimeZone(timeZoneLike: unknown): ZonedDateTime {
    const { epochNanoseconds, calendar } = requireZonedDateTime(this);
    const timeZone = toTemporalTimeZoneIdentifier(timeZoneLike);
    return createTemporalZonedDateTime({ epochNanoseconds, timeZone, calendar });
  }

  withCalendar(calendarLike: unknown): ZonedDateTime {
    const { epochNanoseconds, timeZone } = requireZonedDateTime(this);
    const calendar = toTemporalCalendarIdentifier(calendarLike);
    return createTemporalZonedDateTime({ epochNanoseconds, timeZone, calendar });
  }

  add(temporalDurationLike: unknown, options: unknown = undefined): ZonedDateTime {
    const zoned = requireZonedDateTime(this);
    const duration = toTemporalDurationRecord(temporalDurationLike);
    const overflow = getTemporalOverflowOption(getOptionsObject(options));
    return createWithEpoch(zoned, addZonedDateTime(zoned, duration, overflow));
  }

  subtract(temporalDurationLike: unknown, options: unknown = undefined): ZonedDateTime {
    const zoned = requireZonedDateTime(this);
    const duration = negateDuration(toTemporalDurationRecord(temporalDurationLike));
    const overflow = getTemporalOverflowOption(getOptionsObject(options));
    return createWithEpoch(zoned, addZonedDateTime(zoned, duration, overflow));
  }

  until(other: unknown, options: unknown = undefined): Duration {
    const zoned = requireZonedDateTime(this);
    const otherZoned = toTemporalZonedDateTime(other, undefined);
    return createTemporalDuration(differenceTemporalZonedDateTime("until", zoned, otherZoned, options));
  }

  since(other: unknown, options: unknown = undefined): Duration {
    const zoned = requireZonedDateTime(this);
    const otherZoned = toTemporalZonedDateTime(other, undefined);
    return createTemporalDuration(differenceTemporalZonedDateTime("since", zoned, otherZoned, options));
  }

  round(roundTo: unknown): ZonedDateTime {
    const zoned = requireZonedDateTime(this);
    return createWithEpoch(zoned, roundZonedDateTime(zoned, getDateTimeRoundSettings(roundTo)));
  }

  equals(other: unknown): boolean {
    const { epochNanoseconds, timeZone, calendar } = requireZonedDateTime(this);
    const otherZoned = toTemporalZonedDateTime(other, undefined);
    return (
      compareTimeDuration(epochNanoseconds, otherZoned.epochNanoseconds) === 0 &&
      timeZoneEquals(timeZone, otherZoned.timeZone) &&
      calendar === otherZoned.calendar
    );
  }

  toString(options: unknown = undefined): string {
    const { epochNanoseconds, timeZone, calendar } = requireZonedDateTime(this);
    const resolved = getOptionsObject(options);
    const calendarName = getTemporalShowCalendarNameOption(resolved);
    const digits = getTemporalFractionalSecondDigitsOption(resolved);
    const offset = getTemporalShowOffsetOption(resolved);
    const roundingMode = getRoundingModeOption(resolved, "trunc");
    const smallestOption = getTemporalUnitValuedOption(resolved, "smallestUnit");
    const timeZoneName = getTemporalShowTimeZoneNameOption(resolved);
    const { precision, unit, increment } = resolveSecondsStringPrecision(smallestOption, digits);
    const rounded = roundTemporalInstant(epochNanoseconds, increment, unit, roundingMode);
    const zoned = { epochNanoseconds: rounded, timeZone, calendar };
    return temporalZonedDateTimeToString(zoned, precision, { calendarName, timeZoneName, offset });
  }

  /** (#11123) Without Intl the text of `toString`, but as a DateTimeFormat it has one name for each time zone. */
  toLocaleString(): string {
    const zoned = requireZonedDateTime(this);
    const named = { ...zoned, timeZone: toPrimaryTimeZone(zoned.timeZone) };
    return temporalZonedDateTimeToString(named, AUTO_PRECISION, SHOW_EVERYTHING);
  }

  toJSON(): string {
    return temporalZonedDateTimeToString(requireZonedDateTime(this), AUTO_PRECISION, SHOW_EVERYTHING);
  }

  valueOf(): never {
    throw typeError("use compare() or equals() to compare Temporal.ZonedDateTime");
  }

  startOfDay(): ZonedDateTime {
    const zoned = requireZonedDateTime(this);
    return createWithEpoch(zoned, getStartOfDay(zoned.timeZone, getLocalDateTime(zoned).isoDate));
  }

  getTimeZoneTransition(directionParam: unknown): ZonedDateTime | null {
    const zoned = requireZonedDateTime(this);
    if (directionParam === undefined) throw typeError("options or a direction are required");
    const direction = getDirectionOption(
      typeof directionParam === "string" ? { direction: directionParam } : getOptionsObject(directionParam),
    );
    const transition = getTimeZoneTransition(zoned.timeZone, zoned.epochNanoseconds, direction);
    return transition === undefined ? null : createWithEpoch(zoned, transition);
  }

  toInstant(): Instant {
    return createTemporalInstant(requireZonedDateTime(this).epochNanoseconds);
  }

  toPlainDate(): PlainDate {
    const zoned = requireZonedDateTime(this);
    return createTemporalDate(getLocalDateTime(zoned).isoDate, zoned.calendar);
  }

  toPlainTime(): PlainTime {
    return createTemporalTime(getLocalDateTime(requireZonedDateTime(this)).time);
  }

  toPlainDateTime(): PlainDateTime {
    const { isoDate, time, calendar } = getLocalDateTime(requireZonedDateTime(this));
    return createTemporalDateTime(isoDate, time, calendar);
  }
}

constructors.ZonedDateTime = ZonedDateTime;
