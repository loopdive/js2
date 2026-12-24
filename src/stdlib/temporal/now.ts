// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8576 — Temporal.Now. The clock is that of Date.now, so its times have whole milliseconds.
import {
  createTemporalDate,
  createTemporalDateTime,
  createTemporalInstant,
  createTemporalTime,
  createTemporalZonedDateTime,
} from "./create.js";
import { type EpochNanoseconds, epochMillisecondsToNanoseconds } from "./epoch.js";
import type { Instant } from "./instant.js";
import { dateNow } from "../shared/intrinsics.js";
import type { ISODateTime } from "./iso-date-time.js";
import type { PlainDate } from "./plain-date.js";
import type { PlainDateTime } from "./plain-date-time.js";
import type { PlainTime } from "./plain-time.js";
import { getISODateTimeFor, toTemporalTimeZoneIdentifier } from "./time-zone.js";
import type { ZonedDateTime } from "./zoned-date-time.js";

/** SystemTimeZoneIdentifier. The local time of a native Date is UTC too (#8154). */
const SYSTEM_TIME_ZONE = "UTC";

/** The conversion of the optional argument in every function that takes a time zone. */
function toTimeZoneOrSystem(temporalTimeZoneLike: unknown): string {
  return temporalTimeZoneLike === undefined ? SYSTEM_TIME_ZONE : toTemporalTimeZoneIdentifier(temporalTimeZoneLike);
}

/** SystemUTCEpochNanoseconds. */
function systemUTCEpochNanoseconds(): EpochNanoseconds {
  return epochMillisecondsToNanoseconds(dateNow());
}

/** SystemDateTime. */
function systemDateTime(temporalTimeZoneLike: unknown): ISODateTime {
  return getISODateTimeFor(toTimeZoneOrSystem(temporalTimeZoneLike), systemUTCEpochNanoseconds());
}

/** The functions of the object Temporal.Now. */
export const nowFunctions = {
  timeZoneId(): string {
    return SYSTEM_TIME_ZONE;
  },

  instant(): Instant {
    return createTemporalInstant(systemUTCEpochNanoseconds());
  },

  plainDateTimeISO(temporalTimeZoneLike: unknown = undefined): PlainDateTime {
    const { isoDate, time } = systemDateTime(temporalTimeZoneLike);
    return createTemporalDateTime(isoDate, time, "iso8601");
  },

  zonedDateTimeISO(temporalTimeZoneLike: unknown = undefined): ZonedDateTime {
    const timeZone = toTimeZoneOrSystem(temporalTimeZoneLike);
    return createTemporalZonedDateTime({
      epochNanoseconds: systemUTCEpochNanoseconds(),
      timeZone,
      calendar: "iso8601",
    });
  },

  plainDateISO(temporalTimeZoneLike: unknown = undefined): PlainDate {
    return createTemporalDate(systemDateTime(temporalTimeZoneLike).isoDate, "iso8601");
  },

  plainTimeISO(temporalTimeZoneLike: unknown = undefined): PlainTime {
    return createTemporalTime(systemDateTime(temporalTimeZoneLike).time);
  },
};
