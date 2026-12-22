// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — Temporal.ZonedDateTime as far as Temporal.PlainTime converts from it: an instance and its internal slots. The
// methods come with the ZonedDateTime step of #8341.
import { toConstructorCalendar } from "./calendar-id.js";
import { type EpochNanoseconds, epochNanosecondsToBigInt, toEpochNanoseconds } from "./epoch.js";
import { type ZonedDateTimeSlots, zonedDateTimeSlots } from "./slots.js";
import { toConstructorTimeZone } from "./time-zone.js";

/** RequireInternalSlot(value, [[InitializedTemporalZonedDateTime]]). */
function requireZonedDateTime(value: object): ZonedDateTimeSlots {
  const zoned = zonedDateTimeSlots.get(value);
  if (zoned === undefined) throw new TypeError("receiver is not a Temporal.ZonedDateTime");
  return zoned;
}

/** CreateTemporalZonedDateTime for a valid exact time. */
export function createTemporalZonedDateTime(
  newTarget: typeof ZonedDateTime,
  epochNanoseconds: EpochNanoseconds,
  timeZone: string,
  calendar: string,
): ZonedDateTime {
  const object = Object.create(newTarget.prototype);
  zonedDateTimeSlots.set(object, { epochNanoseconds, timeZone, calendar });
  return object;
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
}
