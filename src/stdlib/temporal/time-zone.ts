// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — the time zones that need no database: UTC, under its names, and fixed offsets.
import { valueOr } from "./abstract-ops.js";
import type { EpochNanoseconds } from "./epoch.js";
import { MINUTE_PRECISION, timeRecordToString } from "./iso-format.js";
import { type ParsedTimeZone, parseTimeZoneIdentifier } from "./iso-parse.js";
import { abs } from "./mathematical.js";
import { type TimeRecord, balanceTime } from "./time-record.js";

/** GetAvailableNamedTimeZoneIdentifier: every zone here is UTC, and each name keeps its own spelling. */
function getAvailableNamedTimeZoneIdentifier(name: string): string {
  const lowercase = name.toLowerCase();
  if (lowercase === "utc") return "UTC";
  if (lowercase === "gmt") return "GMT";
  if (lowercase === "etc/utc") return "Etc/UTC";
  if (lowercase === "etc/gmt") return "Etc/GMT";
  throw new RangeError(`${name} is not an available time zone`);
}

/** FormatOffsetTimeZoneIdentifier. */
function formatOffsetTimeZoneIdentifier(offsetNanoseconds: number): string {
  const sign = offsetNanoseconds < 0 ? "-" : "+";
  return sign + timeRecordToString(balanceTime(abs(offsetNanoseconds)), MINUTE_PRECISION);
}

/** The steps on `timeZone` in the constructor of ZonedDateTime. */
export function toConstructorTimeZone(timeZone: unknown): string {
  if (typeof timeZone !== "string") throw new TypeError("time zone must be a string");
  const parsed = parseTimeZoneIdentifier(timeZone);
  if (parsed === undefined) throw new RangeError(`${timeZone} is not a time zone identifier`);
  if (parsed.offsetNanoseconds === undefined) return getAvailableNamedTimeZoneIdentifier(timeZone);
  return formatOffsetTimeZoneIdentifier(parsed.offsetNanoseconds);
}

/** GetOffsetNanosecondsFor: a named zone is UTC. */
function getOffsetNanosecondsFor(timeZone: string): number {
  const parsed = parseTimeZoneIdentifier(timeZone) as ParsedTimeZone;
  return valueOr(parsed.offsetNanoseconds, 0);
}

/** The time of GetISODateTimeFor. */
export function getTimeFor(timeZone: string, epoch: EpochNanoseconds): TimeRecord {
  return balanceTime((epoch.seconds % 86400) * 1e9 + epoch.nanoseconds + getOffsetNanosecondsFor(timeZone));
}
