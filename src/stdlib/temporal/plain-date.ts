// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8520 — Temporal.PlainDate.
import { isPartialTemporalObject, toIntegerWithTruncation } from "./abstract-ops.js";
import { calendarDateAdd } from "./calendar-date.js";
import {
  DATE_FIELDS,
  calendarDateFromFields,
  calendarMonthDayFromFields,
  calendarYearMonthFromFields,
  mergeCalendarFields,
  prepareCalendarFields,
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
import {
  getTemporalCalendarIdentifierWithISODefault,
  toAnnotatedCalendar,
  toConstructorCalendar,
  toTemporalCalendarIdentifier,
} from "./calendar-id.js";
import {
  constructors,
  createTemporalDate,
  createTemporalDateTime,
  createTemporalDuration,
  createTemporalMonthDay,
  createTemporalYearMonth,
  createTemporalZonedDateTime,
} from "./create.js";
import type { Duration } from "./duration.js";
import {
  type DurationRecord,
  ZERO_DURATION,
  createDateDuration,
  negateDuration,
  toTemporalDurationRecord,
} from "./duration-record.js";
import { differenceISODateWithRounding } from "./duration-relative.js";
import { type PropertyBag, getOptionsObject, isObject } from "../shared/get-option.js";
import { rangeError, requireSlots, setSlots, typeError } from "../shared/intrinsics.js";
import {
  type ISODate,
  compareISODate,
  isLeapYear,
  isValidISODate,
  isoDateWithinLimits,
  isoDayOfWeek,
  isoDayOfYear,
  isoDaysInMonth,
  isoDaysInYear,
  isoWeekOfYear,
  requireISODateWithinLimits,
} from "./iso-calendar.js";
import { getDateTimeSlots } from "./iso-date-time.js";
import { temporalDateToString } from "./iso-format.js";
import { parseTemporalDateTimeString } from "./iso-parse.js";
import { monthCodeToString } from "./month-code.js";
import { truncate } from "../shared/mathematical.js";
import { getDifferenceSettings, getTemporalOverflowOption, getTemporalShowCalendarNameOption } from "./options.js";
import type { PlainDateTime } from "./plain-date-time.js";
import type { PlainMonthDay } from "./plain-month-day.js";
import type { PlainYearMonth } from "./plain-year-month.js";
import { type PlainDateSlots, plainDateSlots } from "./slots.js";
import { timeDurationWith24HourDays } from "./time-duration.js";
import { getEpochNanosecondsFor, toTemporalTimeZoneIdentifier } from "./time-zone.js";
import { toTimeRecordOrMidnight } from "./to-temporal-time.js";
import { SECONDS_PER_DAY } from "./units.js";
import type { ZonedDateTime } from "./zoned-date-time.js";

/** RequireInternalSlot(value, [[InitializedTemporalDate]]). */
function requirePlainDate(value: object): PlainDateSlots {
  return requireSlots(plainDateSlots, value, "Temporal.PlainDate");
}

/** ToTemporalDate, up to the creation of the object. The options are read even where no overflow is possible. */
function toTemporalDate(item: unknown, options: unknown): PlainDateSlots {
  if (!isObject(item)) {
    if (typeof item !== "string") throw typeError("expected a date, an object or a string");
    const { date, annotations } = parseTemporalDateTimeString(item, false);
    const calendar = toAnnotatedCalendar(annotations.calendar);
    getTemporalOverflowOption(getOptionsObject(options));
    return { isoDate: requireISODateWithinLimits(date), calendar };
  }
  const slots = getDateTimeSlots(item);
  if (slots !== undefined) {
    getTemporalOverflowOption(getOptionsObject(options));
    return slots;
  }
  const calendar = getTemporalCalendarIdentifierWithISODefault(item);
  const fields = prepareCalendarFields(calendar, item, DATE_FIELDS);
  const overflow = getTemporalOverflowOption(getOptionsObject(options));
  return { isoDate: calendarDateFromFields(calendar, fields, overflow), calendar };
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
  if (calendar !== other.calendar) throw rangeError("the calendars differ");
  const settings = getDifferenceSettings(operation, getOptionsObject(options), "date", "day");
  if (compareISODate(date.isoDate, other.isoDate) === 0) return ZERO_DURATION;
  const difference = differenceISODateWithRounding(calendar, date.isoDate, other.isoDate, "day", settings);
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
    if (!isValidISODate(isoDate) || !isoDateWithinLimits(isoDate)) throw rangeError("date is out of range");
    setSlots(plainDateSlots, this, { isoDate, calendar: calendarId });
  }

  static from(item: unknown, options: unknown = undefined): PlainDate {
    const { isoDate, calendar } = toTemporalDate(item, options);
    return createTemporalDate(isoDate, calendar);
  }

  static compare(one: unknown, two: unknown): number {
    const oneDate = toTemporalDate(one, undefined).isoDate;
    return compareISODate(oneDate, toTemporalDate(two, undefined).isoDate);
  }

  get calendarId(): string {
    return requirePlainDate(this).calendar;
  }

  get era(): string | undefined {
    return eraOf(requirePlainDate(this));
  }

  get eraYear(): number | undefined {
    return eraYearOf(requirePlainDate(this));
  }

  get year(): number {
    return dateOf(requirePlainDate(this)).year;
  }

  get month(): number {
    return dateOf(requirePlainDate(this)).month;
  }

  get monthCode(): string {
    return monthCodeToString(monthCodeOf(requirePlainDate(this)));
  }

  get day(): number {
    return dateOf(requirePlainDate(this)).day;
  }

  get dayOfWeek(): number {
    return dayOfWeekOf(requirePlainDate(this));
  }

  get dayOfYear(): number {
    return dayOfYearOf(requirePlainDate(this));
  }

  get weekOfYear(): number | undefined {
    return weekOfYearOf(requirePlainDate(this));
  }

  get yearOfWeek(): number | undefined {
    return yearOfWeekOf(requirePlainDate(this));
  }

  get daysInWeek(): number {
    requirePlainDate(this);
    return 7;
  }

  get daysInMonth(): number {
    return daysInMonthOf(requirePlainDate(this));
  }

  get daysInYear(): number {
    return daysInYearOf(requirePlainDate(this));
  }

  get monthsInYear(): number {
    return monthsInYearOf(requirePlainDate(this));
  }

  get inLeapYear(): boolean {
    return inLeapYearOf(requirePlainDate(this));
  }

  add(temporalDurationLike: unknown, options: unknown = undefined): PlainDate {
    const date = requirePlainDate(this);
    const duration = toTemporalDurationRecord(temporalDurationLike);
    return createTemporalDate(addDurationToDate(date, duration, options), date.calendar);
  }

  subtract(temporalDurationLike: unknown, options: unknown = undefined): PlainDate {
    const date = requirePlainDate(this);
    const duration = negateDuration(toTemporalDurationRecord(temporalDurationLike));
    return createTemporalDate(addDurationToDate(date, duration, options), date.calendar);
  }

  with(temporalDateLike: unknown, options: unknown = undefined): PlainDate {
    const date = requirePlainDate(this);
    const { calendar } = date;
    if (!isPartialTemporalObject(temporalDateLike)) {
      throw typeError("expected an object with date properties and neither calendar nor timeZone");
    }
    const fields = mergeCalendarFields(calendar, toDateFields(date, "date"), temporalDateLike, DATE_FIELDS);
    const overflow = getTemporalOverflowOption(getOptionsObject(options));
    return createTemporalDate(calendarDateFromFields(calendar, fields, overflow), calendar);
  }

  withCalendar(calendarLike: unknown): PlainDate {
    const { isoDate } = requirePlainDate(this);
    return createTemporalDate(isoDate, toTemporalCalendarIdentifier(calendarLike));
  }

  until(other: unknown, options: unknown = undefined): Duration {
    const date = requirePlainDate(this);
    const difference = differenceTemporalPlainDate("until", date, toTemporalDate(other, undefined), options);
    return createTemporalDuration(difference);
  }

  since(other: unknown, options: unknown = undefined): Duration {
    const date = requirePlainDate(this);
    const difference = differenceTemporalPlainDate("since", date, toTemporalDate(other, undefined), options);
    return createTemporalDuration(difference);
  }

  equals(other: unknown): boolean {
    const date = requirePlainDate(this);
    const { isoDate, calendar } = toTemporalDate(other, undefined);
    return compareISODate(date.isoDate, isoDate) === 0 && date.calendar === calendar;
  }

  toPlainYearMonth(): PlainYearMonth {
    const date = requirePlainDate(this);
    const { calendar } = date;
    const yearMonth = calendarYearMonthFromFields(calendar, toDateFields(date, "year-month"), "constrain");
    return createTemporalYearMonth(yearMonth, calendar);
  }

  toPlainMonthDay(): PlainMonthDay {
    const date = requirePlainDate(this);
    const { calendar } = date;
    const monthDay = calendarMonthDayFromFields(calendar, toDateFields(date, "date"), "constrain");
    return createTemporalMonthDay(monthDay, calendar);
  }

  toPlainDateTime(temporalTime: unknown = undefined): PlainDateTime {
    const { isoDate, calendar } = requirePlainDate(this);
    const time = toTimeRecordOrMidnight(temporalTime);
    return createTemporalDateTime(isoDate, time, calendar);
  }

  toZonedDateTime(item: unknown): ZonedDateTime {
    const { isoDate, calendar } = requirePlainDate(this);
    const { timeZone, plainTime } = readZonedArgument(item);
    // Without a time, the specification takes the start of the day, which is midnight in every zone here.
    const time = toTimeRecordOrMidnight(plainTime);
    const epochNanoseconds = getEpochNanosecondsFor(timeZone, isoDate, time);
    return createTemporalZonedDateTime({ epochNanoseconds, timeZone, calendar });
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
    throw typeError("use compare() or equals() to compare Temporal.PlainDate");
  }
}

constructors.PlainDate = PlainDate;
