// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8527 — TemporalZonedDateTimeToString.
import {
  type SecondsPrecision,
  type ShowCalendar,
  formatCalendarAnnotation,
  isoDateTimeToString,
} from "./iso-format.js";
import type { ZonedDateTimeSlots } from "./slots.js";
import { formatOffsetTimeZoneIdentifier, getISODateTimeFor, getOffsetNanosecondsFor } from "./time-zone.js";

export type ShowTimeZone = "auto" | "never" | "critical";
export type ShowOffset = "auto" | "never";

/** What follows the date and time, by the names of the options. */
export interface ShownParts {
  readonly calendarName: ShowCalendar;
  readonly timeZoneName: ShowTimeZone;
  readonly offset: ShowOffset;
}

export const SHOW_EVERYTHING: ShownParts = { calendarName: "auto", timeZoneName: "auto", offset: "auto" };

/** TemporalZonedDateTimeToString for an exact time that is already rounded. */
export function temporalZonedDateTimeToString(
  zoned: ZonedDateTimeSlots,
  precision: SecondsPrecision,
  shown: ShownParts,
): string {
  const { epochNanoseconds, timeZone, calendar } = zoned;
  const { isoDate, time } = getISODateTimeFor(timeZone, epochNanoseconds);
  const offset = shown.offset === "never" ? "" : formatOffsetTimeZoneIdentifier(getOffsetNanosecondsFor(timeZone));
  const flag = shown.timeZoneName === "critical" ? "!" : "";
  const annotation = shown.timeZoneName === "never" ? "" : `[${flag}${timeZone}]`;
  const dateTime = isoDateTimeToString(isoDate, time, precision);
  return dateTime + offset + annotation + formatCalendarAnnotation(calendar, shown.calendarName);
}
