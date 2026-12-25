// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8592 — Temporal.PlainMonthDay. The date of its slots is in 1972, except where the constructor was given another year.
import { isPartialTemporalObject, toIntegerWithTruncation } from "./abstract-ops.js";
import {
  DATE_FIELDS,
  YEAR_FIELDS,
  calendarDateFromFields,
  calendarMonthDayFromFields,
  mergeCalendarFields,
  prepareCalendarFields,
  toDateFields,
  withYear,
} from "./calendar-fields.js";
import { dateOf, monthCodeOf } from "./calendar-getters.js";
import { toConstructorCalendar } from "./calendar-id.js";
import { constructors, createTemporalDate, createTemporalMonthDay } from "./create.js";
import { getOptionsObject, isObject } from "../shared/get-option.js";
import { rangeError, requireSlots, setSlots, typeError } from "../shared/intrinsics.js";
import { type ISODate, compareISODate, isValidISODate, isoDateWithinLimits } from "./iso-calendar.js";
import { temporalMonthDayToString } from "./iso-format.js";
import { parseTemporalMonthDayString } from "./iso-parse.js";
import { monthCodeToString } from "./month-code.js";
import { getTemporalOverflowOption, getTemporalShowCalendarNameOption } from "./options.js";
import type { PlainDate } from "./plain-date.js";
import { type PlainDateSlots, plainMonthDaySlots } from "./slots.js";
import { type PartialDateType, toPartialDate } from "./to-partial-date.js";

/** RequireInternalSlot(value, [[InitializedTemporalMonthDay]]). */
function requirePlainMonthDay(value: object): PlainDateSlots {
  return requireSlots(plainMonthDaySlots, value, "Temporal.PlainMonthDay");
}

/** The operations of ToTemporalMonthDay. */
const MONTH_DAY: PartialDateType = {
  slots: plainMonthDaySlots,
  part: "month-day",
  fieldNames: DATE_FIELDS,
  parse: parseTemporalMonthDayString,
  fromFields: calendarMonthDayFromFields,
};

export class PlainMonthDay {
  constructor(isoMonth: unknown, isoDay: unknown, calendar: unknown = undefined, referenceISOYear: unknown = 1972) {
    const month = toIntegerWithTruncation(isoMonth);
    const day = toIntegerWithTruncation(isoDay);
    const calendarId = toConstructorCalendar(calendar);
    const isoDate = { year: toIntegerWithTruncation(referenceISOYear), month, day };
    if (!isValidISODate(isoDate) || !isoDateWithinLimits(isoDate)) {
      throw rangeError("month and day are out of range");
    }
    setSlots(plainMonthDaySlots, this, { isoDate, calendar: calendarId });
  }

  static from(item: unknown, options: unknown = undefined): PlainMonthDay {
    const { isoDate, calendar } = toPartialDate(MONTH_DAY, item, options);
    return createTemporalMonthDay(isoDate, calendar);
  }

  get calendarId(): string {
    return requirePlainMonthDay(this).calendar;
  }

  get monthCode(): string {
    return monthCodeToString(monthCodeOf(requirePlainMonthDay(this)));
  }

  get day(): number {
    return dateOf(requirePlainMonthDay(this)).day;
  }

  with(temporalMonthDayLike: unknown, options: unknown = undefined): PlainMonthDay {
    const monthDay = requirePlainMonthDay(this);
    const { calendar } = monthDay;
    if (!isPartialTemporalObject(temporalMonthDayLike)) {
      throw typeError("expected an object with month or day properties and neither calendar nor timeZone");
    }
    const fields = mergeCalendarFields(
      calendar,
      toDateFields(monthDay, "month-day"),
      temporalMonthDayLike,
      DATE_FIELDS,
    );
    const overflow = getTemporalOverflowOption(getOptionsObject(options));
    return createTemporalMonthDay(calendarMonthDayFromFields(calendar, fields, overflow), calendar);
  }

  equals(other: unknown): boolean {
    const monthDay = requirePlainMonthDay(this);
    const { isoDate, calendar } = toPartialDate(MONTH_DAY, other, undefined);
    return compareISODate(monthDay.isoDate, isoDate) === 0 && monthDay.calendar === calendar;
  }

  toPlainDate(item: unknown): PlainDate {
    const monthDay = requirePlainMonthDay(this);
    const { calendar } = monthDay;
    if (!isObject(item)) throw typeError("expected an object with the property year");
    const fields = withYear(toDateFields(monthDay, "month-day"), prepareCalendarFields(calendar, item, YEAR_FIELDS));
    return createTemporalDate(calendarDateFromFields(calendar, fields, "constrain"), calendar);
  }

  toString(options: unknown = undefined): string {
    const { isoDate, calendar } = requirePlainMonthDay(this);
    return temporalMonthDayToString(isoDate, calendar, getTemporalShowCalendarNameOption(getOptionsObject(options)));
  }

  toLocaleString(): string {
    const { isoDate, calendar } = requirePlainMonthDay(this);
    return temporalMonthDayToString(isoDate, calendar, "auto");
  }

  toJSON(): string {
    const { isoDate, calendar } = requirePlainMonthDay(this);
    return temporalMonthDayToString(isoDate, calendar, "auto");
  }

  valueOf(): never {
    throw typeError("use equals() to compare Temporal.PlainMonthDay");
  }
}

constructors.PlainMonthDay = PlainMonthDay;
