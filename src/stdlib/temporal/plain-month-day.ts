// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8592 — Temporal.PlainMonthDay. The date of its slots is in 1972, except where the constructor was given another year.
import { isObject, isPartialTemporalObject, toIntegerWithTruncation } from "./abstract-ops.js";
import {
  DATE_FIELDS,
  calendarDateFromFields,
  calendarMonthDayFromFields,
  mergeCalendarFields,
  prepareCalendarFields,
} from "./calendar-fields.js";
import {
  getTemporalCalendarIdentifierWithISODefault,
  requireISOCalendar,
  toAnnotatedCalendar,
  toConstructorCalendar,
} from "./calendar-id.js";
import { constructors, createTemporalDate, createTemporalMonthDay } from "./create.js";
import { type ISODate, compareISODate, isValidISODate, isoDateWithinLimits } from "./iso-calendar.js";
import { createMonthCode, temporalMonthDayToString } from "./iso-format.js";
import { parseTemporalMonthDayString } from "./iso-parse.js";
import { getOptionsObject, getTemporalOverflowOption, getTemporalShowCalendarNameOption } from "./options.js";
import type { PlainDate } from "./plain-date.js";
import { type PlainDateSlots, plainMonthDaySlots } from "./slots.js";

/** RequireInternalSlot(value, [[InitializedTemporalMonthDay]]). */
function requirePlainMonthDay(value: object): PlainDateSlots {
  const slots = plainMonthDaySlots.get(value);
  if (slots === undefined) throw new TypeError("receiver is not a Temporal.PlainMonthDay");
  return slots;
}

/** The date of the receiver of a getter, whose calendar must have arithmetic. */
function requireISOPlainMonthDay(value: object): ISODate {
  const { isoDate, calendar } = requirePlainMonthDay(value);
  requireISOCalendar(calendar);
  return isoDate;
}

/** ToTemporalMonthDay, up to the creation of the object. The options are read even where no overflow is possible. */
function toTemporalMonthDay(item: unknown, options: unknown): PlainDateSlots {
  if (!isObject(item)) {
    if (typeof item !== "string") throw new TypeError("expected a month and day, an object or a string");
    const { date, annotations } = parseTemporalMonthDayString(item);
    const calendar = toAnnotatedCalendar(annotations.calendar);
    getTemporalOverflowOption(getOptionsObject(options));
    return { isoDate: calendarMonthDayFromFields(calendar, date, "constrain"), calendar };
  }
  const slots = plainMonthDaySlots.get(item);
  if (slots !== undefined) {
    getTemporalOverflowOption(getOptionsObject(options));
    return slots;
  }
  const calendar = getTemporalCalendarIdentifierWithISODefault(item);
  const fields = prepareCalendarFields(item, DATE_FIELDS);
  const overflow = getTemporalOverflowOption(getOptionsObject(options));
  return { isoDate: calendarMonthDayFromFields(calendar, fields, overflow), calendar };
}

export class PlainMonthDay {
  constructor(isoMonth: unknown, isoDay: unknown, calendar: unknown = undefined, referenceISOYear: unknown = 1972) {
    const month = toIntegerWithTruncation(isoMonth);
    const day = toIntegerWithTruncation(isoDay);
    const calendarId = toConstructorCalendar(calendar);
    const isoDate = { year: toIntegerWithTruncation(referenceISOYear), month, day };
    if (!isValidISODate(isoDate) || !isoDateWithinLimits(isoDate)) {
      throw new RangeError("month and day are out of range");
    }
    plainMonthDaySlots.set(this, { isoDate, calendar: calendarId });
  }

  static from(item: unknown, options: unknown = undefined): PlainMonthDay {
    const { isoDate, calendar } = toTemporalMonthDay(item, options);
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
      throw new TypeError("expected an object with month or day properties and neither calendar nor timeZone");
    }
    requireISOCalendar(calendar);
    const { month, day } = isoDate;
    const fields = mergeCalendarFields({ month, day }, temporalMonthDayLike, DATE_FIELDS);
    const overflow = getTemporalOverflowOption(getOptionsObject(options));
    return createTemporalMonthDay(calendarMonthDayFromFields(calendar, fields, overflow), calendar);
  }

  equals(other: unknown): boolean {
    const monthDay = requirePlainMonthDay(this);
    const { isoDate, calendar } = toTemporalMonthDay(other, undefined);
    return compareISODate(monthDay.isoDate, isoDate) === 0 && monthDay.calendar === calendar;
  }

  toPlainDate(item: unknown): PlainDate {
    const { isoDate, calendar } = requirePlainMonthDay(this);
    if (!isObject(item)) throw new TypeError("expected an object with the property year");
    const { month, day } = isoDate;
    const { year } = prepareCalendarFields(item, ["year"]);
    return createTemporalDate(calendarDateFromFields(calendar, { year, month, day }, "constrain"), calendar);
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
    throw new TypeError("use equals() to compare Temporal.PlainMonthDay");
  }
}

constructors.PlainMonthDay = PlainMonthDay;
