// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — Temporal.ZonedDateTime as far as Temporal.PlainTime converts from it: an instance and its internal slots. The
// methods come with the ZonedDateTime step of #8341.
import { toConstructorCalendar } from "./calendar-id.js";
import { constructors, createTemporalZonedDateTime } from "./create.js";
import { type EpochNanoseconds, epochNanosecondsToBigInt, toEpochNanoseconds } from "./epoch.js";
import { type ISODate, addDaysToISODate } from "./iso-calendar.js";
import { roundISODateTime } from "./iso-date-time.js";
import { type RoundSettings, getDateTimeRoundSettings } from "./options.js";
import { type ZonedDateTimeSlots, zonedDateTimeSlots } from "./slots.js";
import { MIDNIGHT } from "./time-record.js";
import {
  getEpochNanosecondsFor,
  getISODateTimeFor,
  getOffsetNanosecondsFor,
  interpretISODateTimeOffset,
  toConstructorTimeZone,
} from "./time-zone.js";
import type { TimeUnit } from "./units.js";

/** RequireInternalSlot(value, [[InitializedTemporalZonedDateTime]]). */
function requireZonedDateTime(value: object): ZonedDateTimeSlots {
  const zoned = zonedDateTimeSlots.get(value);
  if (zoned === undefined) throw new TypeError("receiver is not a Temporal.ZonedDateTime");
  return zoned;
}

/** Both ends of a day must be exact times, also where only one of them is the result. */
function requireDayWithinLimits(timeZone: string, isoDate: ISODate): void {
  getEpochNanosecondsFor(timeZone, isoDate, MIDNIGHT);
  getEpochNanosecondsFor(timeZone, addDaysToISODate(isoDate, 1), MIDNIGHT);
}

/** The exact time that Temporal.ZonedDateTime.prototype.round computes. */
function roundZonedDateTime(zoned: ZonedDateTimeSlots, settings: RoundSettings<TimeUnit | "day">): EpochNanoseconds {
  const { epochNanoseconds, timeZone } = zoned;
  const { smallestUnit, roundingIncrement, roundingMode } = settings;
  if (smallestUnit === "nanosecond" && roundingIncrement === 1) return epochNanoseconds;
  const { isoDate, time } = getISODateTimeFor(timeZone, epochNanoseconds);
  if (smallestUnit === "day") requireDayWithinLimits(timeZone, isoDate);
  const rounded = roundISODateTime(isoDate, time, roundingIncrement, smallestUnit, roundingMode);
  const offset = getOffsetNanosecondsFor(timeZone);
  return interpretISODateTimeOffset(rounded.isoDate, rounded.time, offset, timeZone, "prefer");
}

export class ZonedDateTime {
  constructor(epochNanoseconds: unknown, timeZone: unknown, calendar: unknown = undefined) {
    zonedDateTimeSlots.set(this, {
      epochNanoseconds: toEpochNanoseconds(epochNanoseconds),
      timeZone: toConstructorTimeZone(timeZone),
      calendar: toConstructorCalendar(calendar),
    });
  }

  get calendarId(): string {
    return requireZonedDateTime(this).calendar;
  }

  get timeZoneId(): string {
    return requireZonedDateTime(this).timeZone;
  }

  get epochNanoseconds(): bigint {
    return epochNanosecondsToBigInt(requireZonedDateTime(this).epochNanoseconds);
  }

  round(roundTo: unknown): ZonedDateTime {
    const zoned = requireZonedDateTime(this);
    const settings = getDateTimeRoundSettings(roundTo);
    return createTemporalZonedDateTime({
      epochNanoseconds: roundZonedDateTime(zoned, settings),
      timeZone: zoned.timeZone,
      calendar: zoned.calendar,
    });
  }
}

constructors.ZonedDateTime = ZonedDateTime;
