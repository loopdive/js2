// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375, #9527 — time zones: those with a name, and fixed offsets. Which exact time a wall-clock time means.
import {
  type EpochNanoseconds,
  MAXIMUM_EPOCH_SECONDS,
  getOffsetEpochNanoseconds,
  getUTCEpochNanoseconds,
} from "./epoch.js";
import { isObject } from "../shared/get-option.js";
import { getSlots, rangeError, typeError } from "../shared/intrinsics.js";
import { type ParsedTimeZone, parseTimeZoneIdentifier } from "./iso-annotations.js";
import { type ISODate, epochDaysToISODate, requireISODaysInRange } from "./iso-calendar.js";
import type { ISODateTime } from "./iso-date-time.js";
import { AUTO_PRECISION, MINUTE_PRECISION, timeRecordToString } from "./iso-format.js";
import { parseTimeZoneOfDateTimeString } from "./iso-parse.js";
import { abs, floor } from "../shared/mathematical.js";
import {
  getAvailableNamedTimeZoneIdentifier,
  getNamedOffset,
  getNextChange,
  getPreviousChange,
  getPrimaryIdentifier,
} from "./named-time-zone.js";
import type { Disambiguation, OffsetOption } from "./options.js";
import { roundNumberToIncrement } from "./rounding.js";
import { zonedDateTimeSlots } from "./slots.js";
import { MIDNIGHT, type TimeRecord, balanceTime } from "./time-record.js";
import { NANOSECONDS_PER_DAY, SECONDS_PER_DAY } from "./units.js";

const NANOSECONDS_PER_MINUTE = 6e10;

/** FormatUTCOffsetNanoseconds, whose result is also the identifier of a time zone with a fixed offset. */
export function formatOffset(offsetNanoseconds: number): string {
  const sign = offsetNanoseconds < 0 ? "-" : "+";
  const precision = offsetNanoseconds % NANOSECONDS_PER_MINUTE === 0 ? MINUTE_PRECISION : AUTO_PRECISION;
  return sign + timeRecordToString(balanceTime(abs(offsetNanoseconds)), precision);
}

/** An offset to the nearest minute. */
function roundOffset(offsetNanoseconds: number): number {
  return roundNumberToIncrement(offsetNanoseconds, NANOSECONDS_PER_MINUTE, "halfExpand");
}

/** FormatDateTimeUTCOffsetRounded for the offset of a time zone at an exact time. */
export function formatOffsetAt(timeZone: string, epoch: EpochNanoseconds): string {
  return formatOffset(roundOffset(getOffsetNanosecondsFor(timeZone, epoch)));
}

/** The canonical spelling of a time zone identifier. */
function toAvailableTimeZoneIdentifier(identifier: string): string {
  const parsed = parseTimeZoneIdentifier(identifier);
  if (parsed === undefined) throw rangeError(`${identifier} is not a time zone identifier`);
  if (parsed.offsetNanoseconds === undefined) return getAvailableNamedTimeZoneIdentifier(identifier);
  return formatOffset(parsed.offsetNanoseconds);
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

/** IsOffsetTimeZoneIdentifier for an available time zone. */
function isOffsetTimeZone(timeZone: string): boolean {
  return timeZone[0] === "+" || timeZone[0] === "-";
}

/** The offset of a time zone with a fixed one, or undefined for a name. */
function getFixedOffset(timeZone: string): number | undefined {
  if (timeZone === "UTC") return 0;
  if (!isOffsetTimeZone(timeZone)) return undefined;
  return (parseTimeZoneIdentifier(timeZone) as ParsedTimeZone).offsetNanoseconds;
}

/** The name that stands for all names of the time zone. One with a fixed offset has no other. */
export const toPrimaryTimeZone = (timeZone: string): string =>
  isOffsetTimeZone(timeZone) ? timeZone : getPrimaryIdentifier(timeZone);

/** TimeZoneEquals. */
export function timeZoneEquals(one: string, two: string): boolean {
  return one === two || toPrimaryTimeZone(one) === toPrimaryTimeZone(two);
}

/** The whole second of an exact time, rounded down. */
function wholeSecond(epoch: EpochNanoseconds): number {
  return epoch.nanoseconds < 0 ? epoch.seconds - 1 : epoch.seconds;
}

/** GetOffsetNanosecondsFor. */
export function getOffsetNanosecondsFor(timeZone: string, epoch: EpochNanoseconds): number {
  const fixed = getFixedOffset(timeZone);
  return fixed === undefined ? getNamedOffset(timeZone, wholeSecond(epoch)) * 1e9 : fixed;
}

/** GetISODateTimeFor. */
export function getISODateTimeFor(timeZone: string, epoch: EpochNanoseconds): ISODateTime {
  const secondsOfDay = epoch.seconds % SECONDS_PER_DAY;
  const nanoseconds = secondsOfDay * 1e9 + epoch.nanoseconds + getOffsetNanosecondsFor(timeZone, epoch);
  const days = (epoch.seconds - secondsOfDay) / SECONDS_PER_DAY + floor(nanoseconds / NANOSECONDS_PER_DAY);
  return { isoDate: epochDaysToISODate(days), time: balanceTime(nanoseconds) };
}

/**
 * GetPossibleEpochNanoseconds, by offsets. `before` and `after` are those a day before and after a wall-clock time. Where
 * they differ, the clock changes near it: a time that occurs twice has both, one that is skipped has neither.
 */
interface PossibleOffsets {
  readonly before: number;
  readonly after: number;
  readonly hasBefore: boolean;
  readonly hasAfter: boolean;
}

function getPossibleOffsets(timeZone: string, isoDate: ISODate, time: TimeRecord): PossibleOffsets {
  const fixed = getFixedOffset(timeZone);
  if (fixed !== undefined) return { before: fixed, after: fixed, hasBefore: true, hasAfter: true };
  const local = wholeSecond(getUTCEpochNanoseconds(isoDate, time));
  const before = getNamedOffset(timeZone, local - SECONDS_PER_DAY);
  const after = getNamedOffset(timeZone, local + SECONDS_PER_DAY);
  return {
    before: before * 1e9,
    after: after * 1e9,
    hasBefore: getNamedOffset(timeZone, local - before) === before,
    hasAfter: getNamedOffset(timeZone, local - after) === after,
  };
}

/** DisambiguatePossibleEpochNanoseconds. A skipped time is read with the offset of the other side of the gap. */
function disambiguate(possible: PossibleOffsets, disambiguation: Disambiguation): number {
  const { before, after, hasBefore, hasAfter } = possible;
  if (before === after) return before;
  if (hasBefore !== hasAfter) return hasBefore ? before : after;
  if (disambiguation === "reject") throw rangeError("the clock skips or repeats this time");
  const isBefore = hasBefore ? disambiguation !== "later" : disambiguation !== "earlier";
  return isBefore ? before : after;
}

/** GetEpochNanosecondsFor. */
export function getEpochNanosecondsFor(
  timeZone: string,
  isoDate: ISODate,
  time: TimeRecord,
  disambiguation: Disambiguation = "compatible",
): EpochNanoseconds {
  const offset = disambiguate(getPossibleOffsets(timeZone, isoDate, time), disambiguation);
  return getOffsetEpochNanoseconds(isoDate, time, offset);
}

/** GetStartOfDay: midnight, or the end of the gap where the clock skips it. */
export function getStartOfDay(timeZone: string, isoDate: ISODate): EpochNanoseconds {
  const { hasBefore, hasAfter } = getPossibleOffsets(timeZone, isoDate, MIDNIGHT);
  const start = getEpochNanosecondsFor(timeZone, isoDate, MIDNIGHT);
  if (hasBefore || hasAfter) return start;
  return { seconds: getPreviousChange(timeZone, start.seconds) as number, nanoseconds: 0 };
}

/** What the program gives besides the date to find an exact time. */
export interface WallClock {
  /** Undefined for the start of the day. */
  readonly time: TimeRecord | undefined;
  /** Undefined for the offset behaviour ~wall~. */
  readonly offsetNanoseconds: number | undefined;
  /** ~match-minutes~: the offset may stand for one that has seconds. */
  readonly isToTheMinute: boolean;
}

/** How to read a wall-clock time that occurs twice or never, or that has an offset the zone does not. */
export interface OffsetRules {
  readonly disambiguation: Disambiguation;
  readonly offsetOption: OffsetOption;
}

/** InterpretISODateTimeOffset. */
export function interpretISODateTimeOffset(
  isoDate: ISODate,
  clock: WallClock,
  timeZone: string,
  { disambiguation, offsetOption }: OffsetRules,
): EpochNanoseconds {
  const { time, offsetNanoseconds, isToTheMinute } = clock;
  if (time === undefined) return getStartOfDay(timeZone, isoDate);
  if (offsetNanoseconds === undefined || offsetOption === "ignore") {
    return getEpochNanosecondsFor(timeZone, isoDate, time, disambiguation);
  }
  if (offsetOption === "use") return getOffsetEpochNanoseconds(isoDate, time, offsetNanoseconds);
  requireISODaysInRange(isoDate);
  const possible = getPossibleOffsets(timeZone, isoDate, time);
  const { before, after, hasBefore, hasAfter } = possible;
  const isMatch = (offset: number) =>
    offset === offsetNanoseconds || (isToTheMinute && roundOffset(offset) === offsetNanoseconds);
  if (hasBefore && isMatch(before)) return getOffsetEpochNanoseconds(isoDate, time, before);
  if (hasAfter && isMatch(after)) return getOffsetEpochNanoseconds(isoDate, time, after);
  if (offsetOption === "reject") throw rangeError(`the offset is not that of ${timeZone}`);
  return getOffsetEpochNanoseconds(isoDate, time, disambiguate(possible, disambiguation));
}

/** The exact time of the next or the previous change of the offset, or undefined where there is none. */
export function getTimeZoneTransition(
  timeZone: string,
  epoch: EpochNanoseconds,
  direction: "next" | "previous",
): EpochNanoseconds | undefined {
  if (getFixedOffset(timeZone) !== undefined) return undefined;
  const second = wholeSecond(epoch);
  // A change at the exact time itself is not a previous one.
  const last = epoch.nanoseconds === 0 ? second - 1 : second;
  const change = direction === "next" ? getNextChange(timeZone, second) : getPreviousChange(timeZone, last);
  if (change === undefined || change > MAXIMUM_EPOCH_SECONDS) return undefined;
  return { seconds: change, nanoseconds: 0 };
}
