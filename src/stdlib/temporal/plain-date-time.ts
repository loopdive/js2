// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — Temporal.PlainDateTime as far as the other types convert from and to it: an instance, its internal slots and
// the getters of its fields. The methods come with the PlainDateTime step of #8341.
import { toIntegerWithTruncation } from "./abstract-ops.js";
import { requireISOCalendar, toConstructorCalendar } from "./calendar-id.js";
import { type ISODate, isValidISODate, isoDateTimeWithinLimits } from "./iso-calendar.js";
import { createMonthCode } from "./iso-format.js";
import { type PlainDateTimeSlots, plainDateTimeSlots } from "./slots.js";
import { type TimeRecord, isValidTime } from "./time-record.js";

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

/** CreateTemporalDateTime. The constructor checks the limits. */
export function createTemporalDateTime(
  newTarget: typeof PlainDateTime,
  isoDate: ISODate,
  time: TimeRecord,
  calendar: string,
): PlainDateTime {
  const { year, month, day } = isoDate;
  const { hour, minute, second, millisecond, microsecond, nanosecond } = time;
  return new newTarget(year, month, day, hour, minute, second, millisecond, microsecond, nanosecond, calendar);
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

  get calendarId(): string {
    return requirePlainDateTime(this).calendar;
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
}
