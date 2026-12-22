// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — Temporal.ZonedDateTime as far as Temporal.PlainTime converts from it: an instance and its internal slots. The
// methods come with the ZonedDateTime step of #8341.
import { toConstructorCalendar } from "./calendar-id.js";
import { toEpochNanoseconds } from "./epoch.js";
import { zonedDateTimeSlots } from "./slots.js";
import { toConstructorTimeZone } from "./time-zone.js";

export class ZonedDateTime {
  constructor(epochNanoseconds: unknown, timeZone: unknown, calendar: unknown = undefined) {
    zonedDateTimeSlots.set(this, {
      epochNanoseconds: toEpochNanoseconds(epochNanoseconds),
      timeZone: toConstructorTimeZone(timeZone),
      calendar: toConstructorCalendar(calendar),
    });
  }
}
