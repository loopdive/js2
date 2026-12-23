// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8592 — Temporal.PlainMonthDay. The date of its slots is in 1972, except where the constructor was given another year.
import { isObject, isPartialTemporalObject, toIntegerWithTruncation } from "./abstract-ops.js";
import {
  DATE_FIELDS,
  calendarDateFromFields,
  calendarMonthDayFromFields,
  isoDateToFields,
  mergeCalendarFields,
  prepareCalendarFields,
} from "./calendar-fields.js";
import { requireISOCalendar, toConstructorCalendar } from "./calendar-id.js";
import { constructors, createTemporalDate, createTemporalMonthDay } from "./create.js";
import { getSlots, rangeError, setSlots, typeError } from "./intrinsics.js";
import { type ISODate, compareISODate, isValidISODate, isoDateWithinLimits } from "./iso-calendar.js";
import { createMonthCode, temporalMonthDayToString } from "./iso-format.js";
import { parseTemporalMonthDayString } from "./iso-parse.js";
import { getOptionsObject, getTemporalOverflowOption, getTemporalShowCalendarNameOption } from "./options.js";
import type { PlainDate } from "./plain-date.js";
import { type PlainDateSlots, plainMonthDaySlots } from "./slots.js";
import { type PartialDateType, toPartialDate } from "./to-partial-date.js";

/** RequireInternalSlot(value, [[InitializedTemporalMonthDay]]). */
function requirePlainMonthDay(value: object): PlainDateSlots {
  const slots = getSlots(plainMonthDaySlots, value);
  if (slots === undefined) throw typeError("receiver is not a Temporal.PlainMonthDay");
  return slots;
}

/** The date of the receiver of a getter, whose calendar must have arithmetic. */
function requireISOPlainMonthDay(value: object): ISODate {
  const { isoDate, calendar } = requirePlainMonthDay(value);
  requireISOCalendar(calendar);
  return isoDate;
}

/** The operations of ToTemporalMonthDay. */
const MONTH_DAY: PartialDateType = {
  slots: plainMonthDaySlots,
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
    return createMonthCode(requireISOPlainMonthDay(this).month);
  }

  get day(): number {
    return requireISOPlainMonthDay(this).day;
  }

  with(temporalMonthDayLike: unknown, options: unknown = undefined): PlainMonthDay {
    const { isoDate, calendar } = requirePlainMonthDay(this);
    if (!isPartialTemporalObject(temporalMonthDayLike)) {
      throw typeError("expected an object with month or day properties and neither calendar nor timeZone");
    }
    requireISOCalendar(calendar);
    const { month, day } = isoDate;
    const fields = mergeCalendarFields(
      isoDateToFields({ year: undefined, month, day }),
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
    const { isoDate, calendar } = requirePlainMonthDay(this);
    if (!isObject(item)) throw typeError("expected an object with the property year");
    const { month, day } = isoDate;
    const { year } = prepareCalendarFields(item, ["year"]);
    return createTemporalDate(
      calendarDateFromFields(calendar, isoDateToFields({ year, month, day }), "constrain"),
      calendar,
    );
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
