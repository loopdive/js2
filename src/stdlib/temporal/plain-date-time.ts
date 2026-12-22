// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8594 — Temporal.PlainDateTime.
import { isObject, isPartialTemporalObject, toIntegerWithTruncation, valueOr } from "./abstract-ops.js";
import {
  DATE_TIME_FIELDS,
  interpretTemporalDateTimeFields,
  mergeCalendarFields,
  prepareCalendarFields,
} from "./calendar-fields.js";
import {
  getTemporalCalendarIdentifierWithISODefault,
  requireISOCalendar,
  toAnnotatedCalendar,
  toConstructorCalendar,
  toTemporalCalendarIdentifier,
} from "./calendar-id.js";
import {
  constructors,
  createTemporalDate,
  createTemporalDateTime,
  createTemporalDuration,
  createTemporalTime,
  createTemporalZonedDateTime,
} from "./create.js";
import type { Duration } from "./duration.js";
import { temporalDurationFromInternal } from "./duration-balance.js";
import { type DurationRecord, negateDuration, toTemporalDurationRecord } from "./duration-record.js";
import { differencePlainDateTimeWithRounding } from "./duration-relative.js";
import {
  type ISODate,
  isLeapYear,
  isValidISODate,
  isoDateTimeWithinLimits,
  isoDayOfWeek,
  isoDayOfYear,
  isoDaysInMonth,
  isoDaysInYear,
  isoWeekOfYear,
} from "./iso-calendar.js";
import {
  type ISODateTime,
  addDurationToISODateTime,
  compareISODateTime,
  getDateTimeSlots,
  requireISODateTimeWithinLimits,
  roundISODateTime,
} from "./iso-date-time.js";
import { AUTO_PRECISION, createMonthCode, temporalDateTimeToString } from "./iso-format.js";
import { parseTemporalDateTimeString } from "./iso-parse.js";
import {
  getDateTimeRoundSettings,
  getDifferenceSettings,
  getOptionsObject,
  getRoundingModeOption,
  getTemporalDisambiguationOption,
  getTemporalFractionalSecondDigitsOption,
  getTemporalOverflowOption,
  getTemporalShowCalendarNameOption,
  getTemporalUnitValuedOption,
  resolveSecondsStringPrecision,
} from "./options.js";
import type { PlainDate } from "./plain-date.js";
import type { PlainTime } from "./plain-time.js";
import { type PlainDateTimeSlots, plainDateTimeSlots } from "./slots.js";
import { MIDNIGHT, isValidTime } from "./time-record.js";
import { getEpochNanosecondsFor, toTemporalTimeZoneIdentifier } from "./time-zone.js";
import { toTimeRecordOrMidnight } from "./to-temporal-time.js";
import type { ZonedDateTime } from "./zoned-date-time.js";

/** RequireInternalSlot(value, [[InitializedTemporalDateTime]]). */
function requirePlainDateTime(value: object): PlainDateTimeSlots {
  const slots = plainDateTimeSlots.get(value);
  if (slots === undefined) throw new TypeError("receiver is not a Temporal.PlainDateTime");
  return slots;
}

/** The date of the receiver of a getter, whose calendar must have arithmetic. */
function requireISODateOf(value: object): ISODate {
  const { isoDate, calendar } = requirePlainDateTime(value);
  requireISOCalendar(calendar);
  return isoDate;
}

/** ToTemporalDateTime, before the check of the limits. The options are read even where no overflow is possible. */
function readTemporalDateTime(item: unknown, options: unknown): PlainDateTimeSlots {
  if (!isObject(item)) {
    if (typeof item !== "string") throw new TypeError("expected a date and time, an object or a string");
    const { date, time, annotations } = parseTemporalDateTimeString(item, false);
    const calendar = toAnnotatedCalendar(annotations.calendar);
    getTemporalOverflowOption(getOptionsObject(options));
    return { isoDate: date, time: valueOr(time, MIDNIGHT), calendar };
  }
  const slots = getDateTimeSlots(item);
  if (slots !== undefined) {
    getTemporalOverflowOption(getOptionsObject(options));
    return slots;
  }
  const calendar = getTemporalCalendarIdentifierWithISODefault(item);
  const fields = prepareCalendarFields(item, DATE_TIME_FIELDS);
  const overflow = getTemporalOverflowOption(getOptionsObject(options));
  const { isoDate, time } = interpretTemporalDateTimeFields(calendar, fields, overflow);
  return { isoDate, time, calendar };
}

/** ToTemporalDateTime, up to the creation of the object. */
function toTemporalDateTime(item: unknown, options: unknown): PlainDateTimeSlots {
  const dateTime = readTemporalDateTime(item, options);
  requireISODateTimeWithinLimits(dateTime);
  return dateTime;
}

/** AddDurationToDateTime, up to the creation of the date and time. */
function addDurationToDateTime(dateTime: PlainDateTimeSlots, duration: DurationRecord, options: unknown): ISODateTime {
  const overflow = getTemporalOverflowOption(getOptionsObject(options));
  return addDurationToISODateTime(dateTime.calendar, dateTime, duration, overflow);
}

/** DifferenceTemporalPlainDateTime, up to the creation of the duration. */
function differenceTemporalPlainDateTime(
  operation: "since" | "until",
  dateTime: PlainDateTimeSlots,
  other: PlainDateTimeSlots,
  options: unknown,
): DurationRecord {
  if (dateTime.calendar !== other.calendar) throw new RangeError("the calendars differ");
  const settings = getDifferenceSettings(operation, getOptionsObject(options), "datetime", "day");
  const { date, time } = differencePlainDateTimeWithRounding(dateTime, other, settings.largestUnit, settings);
  const difference = temporalDurationFromInternal(date, time, settings.largestUnit);
  return operation === "since" ? negateDuration(difference) : difference;
}

export class PlainDateTime {
  constructor(
    isoYear: unknown,
    isoMonth: unknown,
    isoDay: unknown,
    hour: unknown = 0,
    minute: unknown = 0,
    second: unknown = 0,
    millisecond: unknown = 0,
    microsecond: unknown = 0,
    nanosecond: unknown = 0,
    calendar: unknown = undefined,
  ) {
    const isoDate = {
      year: toIntegerWithTruncation(isoYear),
      month: toIntegerWithTruncation(isoMonth),
      day: toIntegerWithTruncation(isoDay),
    };
    const time = {
      hour: toIntegerWithTruncation(hour),
      minute: toIntegerWithTruncation(minute),
      second: toIntegerWithTruncation(second),
      millisecond: toIntegerWithTruncation(millisecond),
      microsecond: toIntegerWithTruncation(microsecond),
      nanosecond: toIntegerWithTruncation(nanosecond),
    };
    const calendarId = toConstructorCalendar(calendar);
    if (!isValidISODate(isoDate) || !isValidTime(time) || !isoDateTimeWithinLimits(isoDate, time)) {
      throw new RangeError("date and time are out of range");
    }
    plainDateTimeSlots.set(this, { isoDate, time, calendar: calendarId });
  }

  static from(item: unknown, options: unknown = undefined): PlainDateTime {
    const { isoDate, time, calendar } = toTemporalDateTime(item, options);
    return createTemporalDateTime(isoDate, time, calendar);
  }

  static compare(one: unknown, two: unknown): number {
    const oneDateTime = toTemporalDateTime(one, undefined);
    return compareISODateTime(oneDateTime, toTemporalDateTime(two, undefined));
  }

  get calendarId(): string {
    return requirePlainDateTime(this).calendar;
  }

  get era(): undefined {
    requireISODateOf(this);
    return undefined;
  }

  get eraYear(): undefined {
    requireISODateOf(this);
    return undefined;
  }

  get year(): number {
    return requireISODateOf(this).year;
  }

  get month(): number {
    return requireISODateOf(this).month;
  }

  get monthCode(): string {
    return createMonthCode(requireISODateOf(this).month);
  }

  get day(): number {
    return requireISODateOf(this).day;
  }

  get hour(): number {
    return requirePlainDateTime(this).time.hour;
  }

  get minute(): number {
    return requirePlainDateTime(this).time.minute;
  }

  get second(): number {
    return requirePlainDateTime(this).time.second;
  }

  get millisecond(): number {
    return requirePlainDateTime(this).time.millisecond;
  }

  get microsecond(): number {
    return requirePlainDateTime(this).time.microsecond;
  }

  get nanosecond(): number {
    return requirePlainDateTime(this).time.nanosecond;
  }

  get dayOfWeek(): number {
    return isoDayOfWeek(requireISODateOf(this));
  }

  get dayOfYear(): number {
    return isoDayOfYear(requireISODateOf(this));
  }

  get weekOfYear(): number {
    return isoWeekOfYear(requireISODateOf(this)).week;
  }

  get yearOfWeek(): number {
    return isoWeekOfYear(requireISODateOf(this)).year;
  }

  get daysInWeek(): number {
    requireISODateOf(this);
    return 7;
  }

  get daysInMonth(): number {
    const { year, month } = requireISODateOf(this);
    return isoDaysInMonth(year, month);
  }

  get daysInYear(): number {
    return isoDaysInYear(requireISODateOf(this).year);
  }

  get monthsInYear(): number {
    requireISODateOf(this);
    return 12;
  }

  get inLeapYear(): boolean {
    return isLeapYear(requireISODateOf(this).year);
  }

  add(temporalDurationLike: unknown, options: unknown = undefined): PlainDateTime {
    const dateTime = requirePlainDateTime(this);
    const duration = toTemporalDurationRecord(temporalDurationLike);
    const { isoDate, time } = addDurationToDateTime(dateTime, duration, options);
    return createTemporalDateTime(isoDate, time, dateTime.calendar);
  }

  subtract(temporalDurationLike: unknown, options: unknown = undefined): PlainDateTime {
    const dateTime = requirePlainDateTime(this);
    const duration = negateDuration(toTemporalDurationRecord(temporalDurationLike));
    const { isoDate, time } = addDurationToDateTime(dateTime, duration, options);
    return createTemporalDateTime(isoDate, time, dateTime.calendar);
  }

  with(temporalDateTimeLike: unknown, options: unknown = undefined): PlainDateTime {
    const { isoDate, time, calendar } = requirePlainDateTime(this);
    if (!isPartialTemporalObject(temporalDateTimeLike)) {
      throw new TypeError("expected an object with date or time properties and neither calendar nor timeZone");
    }
    requireISOCalendar(calendar);
    const { year, month, day } = isoDate;
    const { hour, minute, second, millisecond, microsecond, nanosecond } = time;
    const current = { year, month, day, hour, minute, second, millisecond, microsecond, nanosecond };
    const fields = mergeCalendarFields(current, temporalDateTimeLike, DATE_TIME_FIELDS);
    const overflow = getTemporalOverflowOption(getOptionsObject(options));
    const changed = interpretTemporalDateTimeFields(calendar, fields, overflow);
    return createTemporalDateTime(changed.isoDate, changed.time, calendar);
  }

  withPlainTime(plainTimeLike: unknown = undefined): PlainDateTime {
    const { isoDate, calendar } = requirePlainDateTime(this);
    return createTemporalDateTime(isoDate, toTimeRecordOrMidnight(plainTimeLike), calendar);
  }

  withCalendar(calendarLike: unknown): PlainDateTime {
    const { isoDate, time } = requirePlainDateTime(this);
    return createTemporalDateTime(isoDate, time, toTemporalCalendarIdentifier(calendarLike));
  }

  until(other: unknown, options: unknown = undefined): Duration {
    const dateTime = requirePlainDateTime(this);
    const difference = differenceTemporalPlainDateTime(
      "until",
      dateTime,
      toTemporalDateTime(other, undefined),
      options,
    );
    return createTemporalDuration(difference);
  }

  since(other: unknown, options: unknown = undefined): Duration {
    const dateTime = requirePlainDateTime(this);
    const difference = differenceTemporalPlainDateTime(
      "since",
      dateTime,
      toTemporalDateTime(other, undefined),
      options,
    );
    return createTemporalDuration(difference);
  }

  round(roundTo: unknown): PlainDateTime {
    const { isoDate, time, calendar } = requirePlainDateTime(this);
    const { smallestUnit, roundingMode, roundingIncrement } = getDateTimeRoundSettings(roundTo);
    const rounded = roundISODateTime(isoDate, time, roundingIncrement, smallestUnit, roundingMode);
    return createTemporalDateTime(rounded.isoDate, rounded.time, calendar);
  }

  equals(other: unknown): boolean {
    const dateTime = requirePlainDateTime(this);
    const otherDateTime = toTemporalDateTime(other, undefined);
    return compareISODateTime(dateTime, otherDateTime) === 0 && dateTime.calendar === otherDateTime.calendar;
  }

  toPlainDate(): PlainDate {
    const { isoDate, calendar } = requirePlainDateTime(this);
    return createTemporalDate(isoDate, calendar);
  }

  toPlainTime(): PlainTime {
    return createTemporalTime(requirePlainDateTime(this).time);
  }

  toZonedDateTime(temporalTimeZoneLike: unknown, options: unknown = undefined): ZonedDateTime {
    const { isoDate, time, calendar } = requirePlainDateTime(this);
    const timeZone = toTemporalTimeZoneIdentifier(temporalTimeZoneLike);
    getTemporalDisambiguationOption(getOptionsObject(options));
    const epochNanoseconds = getEpochNanosecondsFor(timeZone, isoDate, time);
    return createTemporalZonedDateTime({ epochNanoseconds, timeZone, calendar });
  }

  toString(options: unknown = undefined): string {
    const { isoDate, time, calendar } = requirePlainDateTime(this);
    const resolved = getOptionsObject(options);
    const showCalendar = getTemporalShowCalendarNameOption(resolved);
    const digits = getTemporalFractionalSecondDigitsOption(resolved);
    const roundingMode = getRoundingModeOption(resolved, "trunc");
    const smallestOption = getTemporalUnitValuedOption(resolved, "smallestUnit");
    const { precision, unit, increment } = resolveSecondsStringPrecision(smallestOption, digits);
    const rounded = roundISODateTime(isoDate, time, increment, unit, roundingMode);
    requireISODateTimeWithinLimits(rounded);
    return temporalDateTimeToString(rounded, calendar, precision, showCalendar);
  }

  toLocaleString(): string {
    const dateTime = requirePlainDateTime(this);
    return temporalDateTimeToString(dateTime, dateTime.calendar, AUTO_PRECISION, "auto");
  }

  toJSON(): string {
    const dateTime = requirePlainDateTime(this);
    return temporalDateTimeToString(dateTime, dateTime.calendar, AUTO_PRECISION, "auto");
  }

  valueOf(): never {
    throw new TypeError("use compare() or equals() to compare Temporal.PlainDateTime");
  }
}

constructors.PlainDateTime = PlainDateTime;
