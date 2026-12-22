// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8527 — Temporal.ZonedDateTime. The time zones are UTC and the fixed offsets.
import { isPartialTemporalObject } from "./abstract-ops.js";
import {
  type CalendarFields,
  ZONED_DATE_TIME_FIELDS,
  interpretTemporalDateTimeFields,
  mergeCalendarFields,
} from "./calendar-fields.js";
import { requireISOCalendar, toConstructorCalendar, toTemporalCalendarIdentifier } from "./calendar-id.js";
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
  epochNanosecondsToBigInt,
  epochNanosecondsToMilliseconds,
  roundTemporalInstant,
  toEpochNanoseconds,
} from "./epoch.js";
import type { Instant } from "./instant.js";
import {
  type ISODate,
  addDaysToISODate,
  isLeapYear,
  isoDayOfWeek,
  isoDayOfYear,
  isoDaysInMonth,
  isoDaysInYear,
  isoWeekOfYear,
} from "./iso-calendar.js";
import { type ISODateTime, roundISODateTime } from "./iso-date-time.js";
import { AUTO_PRECISION, createMonthCode } from "./iso-format.js";
import {
  type RoundSettings,
  checkDirectionOption,
  getDateTimeRoundSettings,
  getOptionsObject,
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
import { type ZonedDateTimeSlots, zonedDateTimeSlots } from "./slots.js";
import { compareTimeDuration } from "./time-duration.js";
import { MIDNIGHT } from "./time-record.js";
import {
  formatOffsetTimeZoneIdentifier,
  getEpochNanosecondsFor,
  getISODateTimeFor,
  getOffsetNanosecondsFor,
  interpretISODateTimeOffset,
  timeZoneEquals,
  toConstructorTimeZone,
  toTemporalTimeZoneIdentifier,
} from "./time-zone.js";
import { toTemporalTime } from "./to-temporal-time.js";
import { getZonedDateTimeOptions, toTemporalZonedDateTime } from "./to-temporal-zoned-date-time.js";
import type { TimeUnit } from "./units.js";
import { addZonedDateTime, differenceTemporalZonedDateTime } from "./zoned-arithmetic.js";
import { SHOW_EVERYTHING, temporalZonedDateTimeToString } from "./zoned-format.js";

/** The fields that `with` can change: a time zone among them is an error. */
const PARTIAL_FIELDS = ZONED_DATE_TIME_FIELDS.filter((name) => name !== "timeZone");

/** RequireInternalSlot(value, [[InitializedTemporalZonedDateTime]]). */
function requireZonedDateTime(value: object): ZonedDateTimeSlots {
  const zoned = zonedDateTimeSlots.get(value);
  if (zoned === undefined) throw new TypeError("receiver is not a Temporal.ZonedDateTime");
  return zoned;
}

function getLocalDateTime(zoned: ZonedDateTimeSlots): ISODateTime {
  return getISODateTimeFor(zoned.timeZone, zoned.epochNanoseconds);
}

/** The local date of the receiver of a getter, whose calendar must have arithmetic. */
function requireISOLocalDate(value: object): ISODate {
  const zoned = requireZonedDateTime(value);
  requireISOCalendar(zoned.calendar);
  return getLocalDateTime(zoned).isoDate;
}

/** The receiver with another exact time. */
function createWithEpoch(zoned: ZonedDateTimeSlots, epochNanoseconds: EpochNanoseconds): ZonedDateTime {
  return createTemporalZonedDateTime({ epochNanoseconds, timeZone: zoned.timeZone, calendar: zoned.calendar });
}

/** Both ends of a day must be exact times, also where only one of them is the result. */
function requireDayWithinLimits(timeZone: string, isoDate: ISODate): void {
  getEpochNanosecondsFor(timeZone, isoDate, MIDNIGHT);
  getEpochNanosecondsFor(timeZone, addDaysToISODate(isoDate, 1), MIDNIGHT);
}

/** The exact time that Temporal.ZonedDateTime.prototype.round computes. */
function roundZonedDateTime(zoned: ZonedDateTimeSlots, settings: RoundSettings<TimeUnit | "day">): EpochNanoseconds {
  const { epochNanoseconds, timeZone } = zoned;
  const { smallestUnit, roundingIncrement, roundingMode } = settings;
  if (smallestUnit === "nanosecond" && roundingIncrement === 1) return epochNanoseconds;
  const { isoDate, time } = getISODateTimeFor(timeZone, epochNanoseconds);
  if (smallestUnit === "day") requireDayWithinLimits(timeZone, isoDate);
  const rounded = roundISODateTime(isoDate, time, roundingIncrement, smallestUnit, roundingMode);
  const offset = getOffsetNanosecondsFor(timeZone);
  return interpretISODateTimeOffset(rounded.isoDate, rounded.time, offset, timeZone, "prefer");
}

/** The fields of the receiver that Temporal.ZonedDateTime.prototype.with starts from. */
function toPartialFields(zoned: ZonedDateTimeSlots): CalendarFields {
  const { isoDate, time } = getLocalDateTime(zoned);
  return {
    year: isoDate.year,
    month: isoDate.month,
    day: isoDate.day,
    hour: time.hour,
    minute: time.minute,
    second: time.second,
    millisecond: time.millisecond,
    microsecond: time.microsecond,
    nanosecond: time.nanosecond,
    offset: getOffsetNanosecondsFor(zoned.timeZone),
  };
}

export class ZonedDateTime {
  constructor(epochNanoseconds: unknown, timeZone: unknown, calendar: unknown = undefined) {
    zonedDateTimeSlots.set(this, {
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

  get era(): undefined {
    requireISOLocalDate(this);
    return undefined;
  }

  get eraYear(): undefined {
    requireISOLocalDate(this);
    return undefined;
  }

  get year(): number {
    return requireISOLocalDate(this).year;
  }

  get month(): number {
    return requireISOLocalDate(this).month;
  }

  get monthCode(): string {
    return createMonthCode(requireISOLocalDate(this).month);
  }

  get day(): number {
    return requireISOLocalDate(this).day;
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
    return isoDayOfWeek(requireISOLocalDate(this));
  }

  get dayOfYear(): number {
    return isoDayOfYear(requireISOLocalDate(this));
  }

  get weekOfYear(): number {
    return isoWeekOfYear(requireISOLocalDate(this)).week;
  }

  get yearOfWeek(): number {
    return isoWeekOfYear(requireISOLocalDate(this)).year;
  }

  get hoursInDay(): number {
    const zoned = requireZonedDateTime(this);
    requireDayWithinLimits(zoned.timeZone, getLocalDateTime(zoned).isoDate);
    return 24;
  }

  get daysInWeek(): number {
    requireISOLocalDate(this);
    return 7;
  }

  get daysInMonth(): number {
    const { year, month } = requireISOLocalDate(this);
    return isoDaysInMonth(year, month);
  }

  get daysInYear(): number {
    return isoDaysInYear(requireISOLocalDate(this).year);
  }

  get monthsInYear(): number {
    requireISOLocalDate(this);
    return 12;
  }

  get inLeapYear(): boolean {
    return isLeapYear(requireISOLocalDate(this).year);
  }

  get offsetNanoseconds(): number {
    return getOffsetNanosecondsFor(requireZonedDateTime(this).timeZone);
  }

  get offset(): string {
    return formatOffsetTimeZoneIdentifier(getOffsetNanosecondsFor(requireZonedDateTime(this).timeZone));
  }

  with(temporalZonedDateTimeLike: unknown, options: unknown = undefined): ZonedDateTime {
    const zoned = requireZonedDateTime(this);
    if (!isPartialTemporalObject(temporalZonedDateTimeLike)) {
      throw new TypeError("expected an object with date or time properties and neither calendar nor timeZone");
    }
    requireISOCalendar(zoned.calendar);
    const fields = mergeCalendarFields(toPartialFields(zoned), temporalZonedDateTimeLike, PARTIAL_FIELDS);
    const { offsetOption, overflow } = getZonedDateTimeOptions(options, "prefer");
    const { isoDate, time } = interpretTemporalDateTimeFields(zoned.calendar, fields, overflow);
    return createWithEpoch(
      zoned,
      interpretISODateTimeOffset(isoDate, time, fields.offset, zoned.timeZone, offsetOption),
    );
  }

  withPlainTime(plainTimeLike: unknown = undefined): ZonedDateTime {
    const zoned = requireZonedDateTime(this);
    const { isoDate } = getLocalDateTime(zoned);
    const time = plainTimeLike === undefined ? MIDNIGHT : toTemporalTime(plainTimeLike, undefined);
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

  toLocaleString(): string {
    return temporalZonedDateTimeToString(requireZonedDateTime(this), AUTO_PRECISION, SHOW_EVERYTHING);
  }

  toJSON(): string {
    return temporalZonedDateTimeToString(requireZonedDateTime(this), AUTO_PRECISION, SHOW_EVERYTHING);
  }

  valueOf(): never {
    throw new TypeError("use compare() or equals() to compare Temporal.ZonedDateTime");
  }

  startOfDay(): ZonedDateTime {
    const zoned = requireZonedDateTime(this);
    const { isoDate } = getLocalDateTime(zoned);
    return createWithEpoch(zoned, getEpochNanosecondsFor(zoned.timeZone, isoDate, MIDNIGHT));
  }

  getTimeZoneTransition(directionParam: unknown): null {
    requireZonedDateTime(this);
    if (directionParam === undefined) throw new TypeError("options or a direction are required");
    checkDirectionOption(
      typeof directionParam === "string" ? { direction: directionParam } : getOptionsObject(directionParam),
    );
    return null;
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
    const zoned = requireZonedDateTime(this);
    const { isoDate, time } = getLocalDateTime(zoned);
    return createTemporalDateTime(isoDate, time, zoned.calendar);
  }
}

constructors.ZonedDateTime = ZonedDateTime;
