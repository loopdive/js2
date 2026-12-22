// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — Temporal.PlainDateTime as far as Temporal.PlainTime converts from it: an instance and its internal slots. The
// methods come with the PlainDateTime step of #8341.
import { toIntegerWithTruncation } from "./abstract-ops.js";
import { toConstructorCalendar } from "./calendar-id.js";
import { isValidISODate, isoDateTimeWithinLimits } from "./iso-calendar.js";
import { plainDateTimeSlots } from "./slots.js";
import { isValidTime } from "./time-record.js";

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
}
