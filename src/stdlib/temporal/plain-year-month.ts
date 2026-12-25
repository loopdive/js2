// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8535 — Temporal.PlainYearMonth. The date of its slots is the first day of the month, except where the constructor was
// given another day.
import { isPartialTemporalObject, toIntegerWithTruncation } from "./abstract-ops.js";
import { calendarDateAdd } from "./calendar-date.js";
import {
  YEAR_MONTH_FIELDS,
  calendarDateFromFields,
  calendarYearMonthFromFields,
  mergeCalendarFields,
  prepareCalendarFields,
  toDateFields,
  withDay,
} from "./calendar-fields.js";
import {
  dateOf,
  daysInMonthOf,
  daysInYearOf,
  eraOf,
  eraYearOf,
  inLeapYearOf,
  monthCodeOf,
  monthsInYearOf,
} from "./calendar-getters.js";
import { toConstructorCalendar } from "./calendar-id.js";
import { constructors, createTemporalDate, createTemporalDuration, createTemporalYearMonth } from "./create.js";
import type { Duration } from "./duration.js";
import {
  type DurationRecord,
  ZERO_DURATION,
  createDateDuration,
  negateDuration,
  toTemporalDurationRecord,
} from "./duration-record.js";
import { differenceISODateWithRounding } from "./duration-relative.js";
import { getOptionsObject, isObject } from "../shared/get-option.js";
import { rangeError, requireSlots, setSlots, typeError } from "../shared/intrinsics.js";
import {
  type ISODate,
  compareISODate,
  isLeapYear,
  isValidISODate,
  isoDaysInMonth,
  isoDaysInYear,
  isoYearMonthWithinLimits,
} from "./iso-calendar.js";
import { temporalYearMonthToString } from "./iso-format.js";
import { parseTemporalYearMonthString } from "./iso-parse.js";
import { monthCodeToString } from "./month-code.js";
import { getDifferenceSettings, getTemporalOverflowOption, getTemporalShowCalendarNameOption } from "./options.js";
import type { PlainDate } from "./plain-date.js";
import { type PlainDateSlots, plainYearMonthSlots } from "./slots.js";
import { timeDurationSign, timeDurationWith24HourDays } from "./time-duration.js";
import { type PartialDateType, toPartialDate } from "./to-partial-date.js";

/** RequireInternalSlot(value, [[InitializedTemporalYearMonth]]). */
function requirePlainYearMonth(value: object): PlainDateSlots {
  return requireSlots(plainYearMonthSlots, value, "Temporal.PlainYearMonth");
}

/** The operations of ToTemporalYearMonth. */
const YEAR_MONTH: PartialDateType = {
  slots: plainYearMonthSlots,
  part: "year-month",
  fieldNames: YEAR_MONTH_FIELDS,
  parse: parseTemporalYearMonthString,
  fromFields: calendarYearMonthFromFields,
};

/** The first day of the month, with which the arithmetic works. No PlainDate has that of the earliest month. */
function toFirstDay(yearMonth: PlainDateSlots): ISODate {
  return calendarDateFromFields(yearMonth.calendar, withDay(toDateFields(yearMonth, "year-month"), 1), "constrain");
}

/** AddDurationToYearMonth, up to the creation of the year and month. */
function addDurationToYearMonth(yearMonth: PlainDateSlots, duration: DurationRecord, options: unknown): ISODate {
  const { calendar } = yearMonth;
  const overflow = getTemporalOverflowOption(getOptionsObject(options));
  if (duration.weeks !== 0 || timeDurationSign(timeDurationWith24HourDays(duration)) !== 0) {
    throw rangeError("only years and months can be added to a year and month");
  }
  const months = createDateDuration(duration.years, duration.months, 0, 0);
  const added = calendarDateAdd(calendar, toFirstDay(yearMonth), months, overflow);
  return calendarYearMonthFromFields(calendar, toDateFields({ isoDate: added, calendar }, "year-month"), overflow);
}

/** DifferenceTemporalPlainYearMonth, up to the creation of the duration. */
function differenceTemporalPlainYearMonth(
  operation: "since" | "until",
  yearMonth: PlainDateSlots,
  other: PlainDateSlots,
  options: unknown,
): DurationRecord {
  const { calendar } = yearMonth;
  if (calendar !== other.calendar) throw rangeError("the calendars differ");
  const settings = getDifferenceSettings(operation, getOptionsObject(options), "year-month", "year");
  if (compareISODate(yearMonth.isoDate, other.isoDate) === 0) return ZERO_DURATION;
  const difference = differenceISODateWithRounding(
    calendar,
    toFirstDay(yearMonth),
    toFirstDay(other),
    "month",
    settings,
  );
  return operation === "since" ? negateDuration(difference) : difference;
}

export class PlainYearMonth {
  constructor(isoYear: unknown, isoMonth: unknown, calendar: unknown = undefined, referenceISODay: unknown = 1) {
    const year = toIntegerWithTruncation(isoYear);
    const month = toIntegerWithTruncation(isoMonth);
    const calendarId = toConstructorCalendar(calendar);
    const isoDate = { year, month, day: toIntegerWithTruncation(referenceISODay) };
    if (!isValidISODate(isoDate) || !isoYearMonthWithinLimits(isoDate)) {
      throw rangeError("year and month are out of range");
    }
    setSlots(plainYearMonthSlots, this, { isoDate, calendar: calendarId });
  }

  static from(item: unknown, options: unknown = undefined): PlainYearMonth {
    const { isoDate, calendar } = toPartialDate(YEAR_MONTH, item, options);
    return createTemporalYearMonth(isoDate, calendar);
  }

  static compare(one: unknown, two: unknown): number {
    const oneDate = toPartialDate(YEAR_MONTH, one, undefined).isoDate;
    return compareISODate(oneDate, toPartialDate(YEAR_MONTH, two, undefined).isoDate);
  }

  get calendarId(): string {
    return requirePlainYearMonth(this).calendar;
  }

  get era(): string | undefined {
    return eraOf(requirePlainYearMonth(this));
  }

  get eraYear(): number | undefined {
    return eraYearOf(requirePlainYearMonth(this));
  }

  get year(): number {
    return dateOf(requirePlainYearMonth(this)).year;
  }

  get month(): number {
    return dateOf(requirePlainYearMonth(this)).month;
  }

  get monthCode(): string {
    return monthCodeToString(monthCodeOf(requirePlainYearMonth(this)));
  }

  get daysInYear(): number {
    return daysInYearOf(requirePlainYearMonth(this));
  }

  get daysInMonth(): number {
    return daysInMonthOf(requirePlainYearMonth(this));
  }

  get monthsInYear(): number {
    return monthsInYearOf(requirePlainYearMonth(this));
  }

  get inLeapYear(): boolean {
    return inLeapYearOf(requirePlainYearMonth(this));
  }

  add(temporalDurationLike: unknown, options: unknown = undefined): PlainYearMonth {
    const yearMonth = requirePlainYearMonth(this);
    const duration = toTemporalDurationRecord(temporalDurationLike);
    return createTemporalYearMonth(addDurationToYearMonth(yearMonth, duration, options), yearMonth.calendar);
  }

  subtract(temporalDurationLike: unknown, options: unknown = undefined): PlainYearMonth {
    const yearMonth = requirePlainYearMonth(this);
    const duration = negateDuration(toTemporalDurationRecord(temporalDurationLike));
    return createTemporalYearMonth(addDurationToYearMonth(yearMonth, duration, options), yearMonth.calendar);
  }

  with(temporalYearMonthLike: unknown, options: unknown = undefined): PlainYearMonth {
    const yearMonth = requirePlainYearMonth(this);
    const { calendar } = yearMonth;
    if (!isPartialTemporalObject(temporalYearMonthLike)) {
      throw typeError("expected an object with year or month properties and neither calendar nor timeZone");
    }
    const fields = mergeCalendarFields(
      calendar,
      toDateFields(yearMonth, "year-month"),
      temporalYearMonthLike,
      YEAR_MONTH_FIELDS,
    );
    const overflow = getTemporalOverflowOption(getOptionsObject(options));
    return createTemporalYearMonth(calendarYearMonthFromFields(calendar, fields, overflow), calendar);
  }

  until(other: unknown, options: unknown = undefined): Duration {
    const yearMonth = requirePlainYearMonth(this);
    const difference = differenceTemporalPlainYearMonth(
      "until",
      yearMonth,
      toPartialDate(YEAR_MONTH, other, undefined),
      options,
    );
    return createTemporalDuration(difference);
  }

  since(other: unknown, options: unknown = undefined): Duration {
    const yearMonth = requirePlainYearMonth(this);
    const difference = differenceTemporalPlainYearMonth(
      "since",
      yearMonth,
      toPartialDate(YEAR_MONTH, other, undefined),
      options,
    );
    return createTemporalDuration(difference);
  }

  equals(other: unknown): boolean {
    const yearMonth = requirePlainYearMonth(this);
    const { isoDate, calendar } = toPartialDate(YEAR_MONTH, other, undefined);
    return compareISODate(yearMonth.isoDate, isoDate) === 0 && yearMonth.calendar === calendar;
  }

  toPlainDate(item: unknown): PlainDate {
    const yearMonth = requirePlainYearMonth(this);
    const { calendar } = yearMonth;
    if (!isObject(item)) throw typeError("expected an object with the property day");
    const { day } = prepareCalendarFields(calendar, item, ["day"]);
    return createTemporalDate(
      calendarDateFromFields(calendar, withDay(toDateFields(yearMonth, "year-month"), day), "constrain"),
      calendar,
    );
  }

  toString(options: unknown = undefined): string {
    const { isoDate, calendar } = requirePlainYearMonth(this);
    return temporalYearMonthToString(isoDate, calendar, getTemporalShowCalendarNameOption(getOptionsObject(options)));
  }

  toLocaleString(): string {
    const { isoDate, calendar } = requirePlainYearMonth(this);
    return temporalYearMonthToString(isoDate, calendar, "auto");
  }

  toJSON(): string {
    const { isoDate, calendar } = requirePlainYearMonth(this);
    return temporalYearMonthToString(isoDate, calendar, "auto");
  }

  valueOf(): never {
    throw typeError("use compare() or equals() to compare Temporal.PlainYearMonth");
  }
}

constructors.PlainYearMonth = PlainYearMonth;
