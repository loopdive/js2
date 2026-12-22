// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8520 — Temporal.PlainDate. The conversions to PlainYearMonth and PlainMonthDay come with these types.
import { type PropertyBag, isObject, isPartialTemporalObject, toIntegerWithTruncation } from "./abstract-ops.js";
import { calendarDateAdd, calendarDateUntil } from "./calendar-date.js";
import { DATE_FIELDS, calendarDateFromFields, mergeCalendarFields, prepareCalendarFields } from "./calendar-fields.js";
import {
  getTemporalCalendarIdentifierWithISODefault,
  requireISOCalendar,
  toAnnotatedCalendar,
  toConstructorCalendar,
  toTemporalCalendarIdentifier,
} from "./calendar-id.js";
import { Duration, createTemporalDuration, toTemporalDurationRecord } from "./duration.js";
import { type DurationRecord, ZERO_DURATION, createDateDuration, negateDuration } from "./duration-record.js";
import { roundRelativeDuration } from "./duration-relative.js";
import { getUTCEpochNanoseconds } from "./epoch.js";
import {
  type ISODate,
  compareISODate,
  isLeapYear,
  isValidISODate,
  isoDateWithinLimits,
  isoDayOfWeek,
  isoDayOfYear,
  isoDaysInMonth,
  isoWeekOfYear,
  requireISODateWithinLimits,
} from "./iso-calendar.js";
import { createMonthCode, temporalDateToString } from "./iso-format.js";
import { parseTemporalDateTimeString } from "./iso-parse.js";
import { truncate } from "./mathematical.js";
import {
  getDifferenceSettings,
  getOptionsObject,
  getTemporalOverflowOption,
  getTemporalShowCalendarNameOption,
} from "./options.js";
import { PlainDateTime, createTemporalDateTime } from "./plain-date-time.js";
import { toTemporalTime } from "./plain-time.js";
import { type PlainDateSlots, plainDateSlots, plainDateTimeSlots, zonedDateTimeSlots } from "./slots.js";
import { timeDurationWith24HourDays } from "./time-duration.js";
import { MIDNIGHT } from "./time-record.js";
import { getEpochNanosecondsFor, getISODateTimeFor, toTemporalTimeZoneIdentifier } from "./time-zone.js";
import { SECONDS_PER_DAY } from "./units.js";
import { ZonedDateTime, createTemporalZonedDateTime } from "./zoned-date-time.js";

/** RequireInternalSlot(value, [[InitializedTemporalDate]]). */
function requirePlainDate(value: object): PlainDateSlots {
  const slots = plainDateSlots.get(value);
  if (slots === undefined) throw new TypeError("receiver is not a Temporal.PlainDate");
  return slots;
}

/** The date of the receiver of a getter, whose calendar must have arithmetic. */
function requireISOPlainDate(value: object): ISODate {
  const { isoDate, calendar } = requirePlainDate(value);
  requireISOCalendar(calendar);
  return isoDate;
}

/** The date and calendar of an object of a type that has them, or undefined for any other object. */
function getDateSlots(item: object): PlainDateSlots | undefined {
  const zoned = zonedDateTimeSlots.get(item);
  if (zoned === undefined) return plainDateSlots.get(item) || plainDateTimeSlots.get(item);
  return { isoDate: getISODateTimeFor(zoned.timeZone, zoned.epochNanoseconds).isoDate, calendar: zoned.calendar };
}

/** ToTemporalDate, up to the creation of the object. The options are read even where no overflow is possible. */
function toTemporalDate(item: unknown, options: unknown): PlainDateSlots {
  if (!isObject(item)) {
    if (typeof item !== "string") throw new TypeError("expected a date, an object or a string");
    const { date, annotations } = parseTemporalDateTimeString(item, false);
    const calendar = toAnnotatedCalendar(annotations.calendar);
    getTemporalOverflowOption(getOptionsObject(options));
    return { isoDate: requireISODateWithinLimits(date), calendar };
  }
  const slots = getDateSlots(item);
  if (slots !== undefined) {
    getTemporalOverflowOption(getOptionsObject(options));
    return slots;
  }
  const calendar = getTemporalCalendarIdentifierWithISODefault(item);
  const fields = prepareCalendarFields(item, DATE_FIELDS);
  const overflow = getTemporalOverflowOption(getOptionsObject(options));
  return { isoDate: calendarDateFromFields(calendar, fields, overflow), calendar };
}

/** CreateTemporalDate for a valid date. */
function createTemporalDate(newTarget: typeof PlainDate, isoDate: ISODate, calendar: string): PlainDate {
  return new newTarget(isoDate.year, isoDate.month, isoDate.day, calendar);
}

/** AddDurationToDate, with ToDateDurationRecordWithoutTime in it. */
function addDurationToDate(date: PlainDateSlots, duration: DurationRecord, options: unknown): ISODate {
  const { years, months, weeks } = duration;
  const days = truncate(timeDurationWith24HourDays(duration).seconds / SECONDS_PER_DAY);
  const overflow = getTemporalOverflowOption(getOptionsObject(options));
  return calendarDateAdd(date.calendar, date.isoDate, createDateDuration(years, months, weeks, days), overflow);
}

/** DifferenceTemporalPlainDate, up to the creation of the duration. */
function differenceTemporalPlainDate(
  operation: "since" | "until",
  date: PlainDateSlots,
  other: PlainDateSlots,
  options: unknown,
): DurationRecord {
  const { calendar } = date;
  if (calendar !== other.calendar) throw new RangeError("the calendars differ");
  const settings = getDifferenceSettings(operation, getOptionsObject(options), "date", "day");
  if (compareISODate(date.isoDate, other.isoDate) === 0) return ZERO_DURATION;
  const { largestUnit, smallestUnit, roundingIncrement } = settings;
  let difference = calendarDateUntil(calendar, date.isoDate, other.isoDate, largestUnit);
  if (smallestUnit !== "day" || roundingIncrement !== 1) {
    difference = roundRelativeDuration(
      { date: difference, time: { seconds: 0, nanoseconds: 0 } },
      getUTCEpochNanoseconds(other.isoDate, MIDNIGHT),
      { isoDate: date.isoDate, time: MIDNIGHT, calendar },
      largestUnit,
      settings,
    ).date;
  }
  return operation === "since" ? negateDuration(difference) : difference;
}

/** The argument of toZonedDateTime: a time zone, or an object with `timeZone` and perhaps `plainTime`. */
function readZonedArgument(item: unknown): { readonly timeZone: string; readonly plainTime: unknown } {
  const timeZoneLike = isObject(item) ? item.timeZone : undefined;
  if (timeZoneLike === undefined) return { timeZone: toTemporalTimeZoneIdentifier(item), plainTime: undefined };
  const timeZone = toTemporalTimeZoneIdentifier(timeZoneLike);
  return { timeZone, plainTime: (item as PropertyBag).plainTime };
}

export class PlainDate {
  constructor(isoYear: unknown, isoMonth: unknown, isoDay: unknown, calendar: unknown = undefined) {
    const isoDate = {
      year: toIntegerWithTruncation(isoYear),
      month: toIntegerWithTruncation(isoMonth),
      day: toIntegerWithTruncation(isoDay),
    };
    const calendarId = toConstructorCalendar(calendar);
    if (!isValidISODate(isoDate) || !isoDateWithinLimits(isoDate)) throw new RangeError("date is out of range");
    plainDateSlots.set(this, { isoDate, calendar: calendarId });
  }

  static from(item: unknown, options: unknown = undefined): PlainDate {
    const { isoDate, calendar } = toTemporalDate(item, options);
    return createTemporalDate(PlainDate, isoDate, calendar);
  }

  static compare(one: unknown, two: unknown): number {
    const oneDate = toTemporalDate(one, undefined).isoDate;
    return compareISODate(oneDate, toTemporalDate(two, undefined).isoDate);
  }

  get calendarId(): string {
    return requirePlainDate(this).calendar;
  }

  get era(): undefined {
    requireISOPlainDate(this);
    return undefined;
  }

  get eraYear(): undefined {
    requireISOPlainDate(this);
    return undefined;
  }

  get year(): number {
    return requireISOPlainDate(this).year;
  }

  get month(): number {
    return requireISOPlainDate(this).month;
  }

  get monthCode(): string {
    return createMonthCode(requireISOPlainDate(this).month);
  }

  get day(): number {
    return requireISOPlainDate(this).day;
  }

  get dayOfWeek(): number {
    return isoDayOfWeek(requireISOPlainDate(this));
  }

  get dayOfYear(): number {
    return isoDayOfYear(requireISOPlainDate(this));
  }

  get weekOfYear(): number {
    return isoWeekOfYear(requireISOPlainDate(this)).week;
  }

  get yearOfWeek(): number {
    return isoWeekOfYear(requireISOPlainDate(this)).year;
  }

  get daysInWeek(): number {
    requireISOPlainDate(this);
    return 7;
  }

  get daysInMonth(): number {
    const { year, month } = requireISOPlainDate(this);
    return isoDaysInMonth(year, month);
  }

  get daysInYear(): number {
    return isLeapYear(requireISOPlainDate(this).year) ? 366 : 365;
  }

  get monthsInYear(): number {
    requireISOPlainDate(this);
    return 12;
  }

  get inLeapYear(): boolean {
    return isLeapYear(requireISOPlainDate(this).year);
  }

  add(temporalDurationLike: unknown, options: unknown = undefined): PlainDate {
    const date = requirePlainDate(this);
    const duration = toTemporalDurationRecord(temporalDurationLike);
    return createTemporalDate(PlainDate, addDurationToDate(date, duration, options), date.calendar);
  }

  subtract(temporalDurationLike: unknown, options: unknown = undefined): PlainDate {
    const date = requirePlainDate(this);
    const duration = negateDuration(toTemporalDurationRecord(temporalDurationLike));
    return createTemporalDate(PlainDate, addDurationToDate(date, duration, options), date.calendar);
  }

  with(temporalDateLike: unknown, options: unknown = undefined): PlainDate {
    const { isoDate, calendar } = requirePlainDate(this);
    if (!isPartialTemporalObject(temporalDateLike)) {
      throw new TypeError("expected an object with date properties and neither calendar nor timeZone");
    }
    requireISOCalendar(calendar);
    const fields = mergeCalendarFields(isoDate, temporalDateLike, DATE_FIELDS);
    const overflow = getTemporalOverflowOption(getOptionsObject(options));
    return createTemporalDate(PlainDate, calendarDateFromFields(calendar, fields, overflow), calendar);
  }

  withCalendar(calendarLike: unknown): PlainDate {
    const { isoDate } = requirePlainDate(this);
    return createTemporalDate(PlainDate, isoDate, toTemporalCalendarIdentifier(calendarLike));
  }

  until(other: unknown, options: unknown = undefined): Duration {
    const date = requirePlainDate(this);
    const difference = differenceTemporalPlainDate("until", date, toTemporalDate(other, undefined), options);
    return createTemporalDuration(Duration, difference);
  }

  since(other: unknown, options: unknown = undefined): Duration {
    const date = requirePlainDate(this);
    const difference = differenceTemporalPlainDate("since", date, toTemporalDate(other, undefined), options);
    return createTemporalDuration(Duration, difference);
  }

  equals(other: unknown): boolean {
    const date = requirePlainDate(this);
    const { isoDate, calendar } = toTemporalDate(other, undefined);
    return compareISODate(date.isoDate, isoDate) === 0 && date.calendar === calendar;
  }

  toPlainDateTime(temporalTime: unknown = undefined): PlainDateTime {
    const { isoDate, calendar } = requirePlainDate(this);
    const time = temporalTime === undefined ? MIDNIGHT : toTemporalTime(temporalTime, undefined);
    return createTemporalDateTime(PlainDateTime, isoDate, time, calendar);
  }

  toZonedDateTime(item: unknown): ZonedDateTime {
    const { isoDate, calendar } = requirePlainDate(this);
    const { timeZone, plainTime } = readZonedArgument(item);
    const time = plainTime === undefined ? MIDNIGHT : toTemporalTime(plainTime, undefined);
    return createTemporalZonedDateTime(
      ZonedDateTime,
      getEpochNanosecondsFor(timeZone, isoDate, time),
      timeZone,
      calendar,
    );
  }

  toString(options: unknown = undefined): string {
    const { isoDate, calendar } = requirePlainDate(this);
    return temporalDateToString(isoDate, calendar, getTemporalShowCalendarNameOption(getOptionsObject(options)));
  }

  toLocaleString(): string {
    const { isoDate, calendar } = requirePlainDate(this);
    return temporalDateToString(isoDate, calendar, "auto");
  }

  toJSON(): string {
    const { isoDate, calendar } = requirePlainDate(this);
    return temporalDateToString(isoDate, calendar, "auto");
  }

  valueOf(): never {
    throw new TypeError("use compare() or equals() to compare Temporal.PlainDate");
  }
}
