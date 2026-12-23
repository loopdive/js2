// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — the time zones that need no database: UTC, under its names, and fixed offsets.
import { valueOr } from "./abstract-ops.js";
import { toLowercase } from "../shared/ascii.js";
import { type EpochNanoseconds, getOffsetEpochNanoseconds } from "./epoch.js";
import { isObject } from "../shared/get-option.js";
import { getSlots, rangeError, typeError } from "../shared/intrinsics.js";
import { type ParsedTimeZone, parseTimeZoneIdentifier } from "./iso-annotations.js";
import { type ISODate, epochDaysToISODate, requireISODaysInRange } from "./iso-calendar.js";
import type { ISODateTime } from "./iso-date-time.js";
import { MINUTE_PRECISION, timeRecordToString } from "./iso-format.js";
import { parseTimeZoneOfDateTimeString } from "./iso-parse.js";
import { abs, floor } from "../shared/mathematical.js";
import type { OffsetOption } from "./options.js";
import { zonedDateTimeSlots } from "./slots.js";
import { type TimeRecord, balanceTime } from "./time-record.js";
import { NANOSECONDS_PER_DAY, SECONDS_PER_DAY } from "./units.js";

/** GetAvailableNamedTimeZoneIdentifier: every zone here is UTC, and each name keeps its own spelling. */
function getAvailableNamedTimeZoneIdentifier(name: string): string {
  const lowercase = toLowercase(name);
  if (lowercase === "utc") return "UTC";
  if (lowercase === "gmt") return "GMT";
  if (lowercase === "etc/utc") return "Etc/UTC";
  if (lowercase === "etc/gmt") return "Etc/GMT";
  throw rangeError(`${name} is not an available time zone`);
}

/** FormatOffsetTimeZoneIdentifier. */
export function formatOffsetTimeZoneIdentifier(offsetNanoseconds: number): string {
  const sign = offsetNanoseconds < 0 ? "-" : "+";
  return sign + timeRecordToString(balanceTime(abs(offsetNanoseconds)), MINUTE_PRECISION);
}

/** The canonical spelling of a time zone identifier. */
function toAvailableTimeZoneIdentifier(identifier: string): string {
  const parsed = parseTimeZoneIdentifier(identifier);
  if (parsed === undefined) throw rangeError(`${identifier} is not a time zone identifier`);
  if (parsed.offsetNanoseconds === undefined) return getAvailableNamedTimeZoneIdentifier(identifier);
  return formatOffsetTimeZoneIdentifier(parsed.offsetNanoseconds);
}

/** The steps on `timeZone` in the constructor of ZonedDateTime. */
export function toConstructorTimeZone(timeZone: unknown): string {
  if (typeof timeZone !== "string") throw typeError("time zone must be a string");
  return toAvailableTimeZoneIdentifier(timeZone);
}

/** ToTemporalTimeZoneIdentifier, with ParseTemporalTimeZoneString in it. */
export function toTemporalTimeZoneIdentifier(timeZoneLike: unknown): string {
  if (isObject(timeZoneLike)) {
    const zoned = getSlots(zonedDateTimeSlots, timeZoneLike);
    if (zoned !== undefined) return zoned.timeZone;
  }
  if (typeof timeZoneLike !== "string") throw typeError("time zone must be a string or a Temporal.ZonedDateTime");
  const isIdentifier = parseTimeZoneIdentifier(timeZoneLike) !== undefined;
  return toAvailableTimeZoneIdentifier(isIdentifier ? timeZoneLike : parseTimeZoneOfDateTimeString(timeZoneLike));
}

/** TimeZoneEquals. Every name stands for the one primary identifier "UTC", which no offset equals. */
export function timeZoneEquals(one: string, two: string): boolean {
  const { offsetNanoseconds } = parseTimeZoneIdentifier(one) as ParsedTimeZone;
  return offsetNanoseconds === (parseTimeZoneIdentifier(two) as ParsedTimeZone).offsetNanoseconds;
}

/** GetOffsetNanosecondsFor: a named zone is UTC. */
export function getOffsetNanosecondsFor(timeZone: string): number {
  const parsed = parseTimeZoneIdentifier(timeZone) as ParsedTimeZone;
  return valueOr(parsed.offsetNanoseconds, 0);
}

/** GetISODateTimeFor. */
export function getISODateTimeFor(timeZone: string, epoch: EpochNanoseconds): ISODateTime {
  const secondsOfDay = epoch.seconds % SECONDS_PER_DAY;
  const nanoseconds = secondsOfDay * 1e9 + epoch.nanoseconds + getOffsetNanosecondsFor(timeZone);
  const days = (epoch.seconds - secondsOfDay) / SECONDS_PER_DAY + floor(nanoseconds / NANOSECONDS_PER_DAY);
  return { isoDate: epochDaysToISODate(days), time: balanceTime(nanoseconds) };
}

/** GetEpochNanosecondsFor and GetStartOfDay: with a fixed offset every wall-clock time occurs exactly once. */
export function getEpochNanosecondsFor(timeZone: string, isoDate: ISODate, time: TimeRecord): EpochNanoseconds {
  return getOffsetEpochNanoseconds(isoDate, time, getOffsetNanosecondsFor(timeZone));
}

/** InterpretISODateTimeOffset. `offsetNanoseconds` is undefined for the offset behaviour ~wall~. */
export function interpretISODateTimeOffset(
  isoDate: ISODate,
  time: TimeRecord,
  offsetNanoseconds: number | undefined,
  timeZone: string,
  offsetOption: OffsetOption,
): EpochNanoseconds {
  if (offsetNanoseconds === undefined || offsetOption === "ignore") {
    return getEpochNanosecondsFor(timeZone, isoDate, time);
  }
  if (offsetOption === "use") return getOffsetEpochNanoseconds(isoDate, time, offsetNanoseconds);
  requireISODaysInRange(isoDate);
  if (offsetOption === "reject" && offsetNanoseconds !== getOffsetNanosecondsFor(timeZone)) {
    throw rangeError(`the offset is not that of ${timeZone}`);
  }
  return getEpochNanosecondsFor(timeZone, isoDate, time);
}
