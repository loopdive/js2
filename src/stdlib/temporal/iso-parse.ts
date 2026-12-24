// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — ParseISODateTime: ISO 8601 / RFC 9557 strings, one function for each goal that a Temporal type reads.
import { toLowercase } from "../shared/ascii.js";
import { rangeError, sliceText } from "../shared/intrinsics.js";
import { type ParsedAnnotations, takeAnnotations } from "./iso-annotations.js";
import { type ISODate, isValidISODate } from "./iso-calendar.js";
import { parseDateTimeUTCOffset, takeSeparator, takeTime, takeUTCOffset } from "./iso-time-parse.js";
import { indexOf } from "../shared/lists.js";
import { type TextCursor, atEnd, takeCharacter, takeDigits, takeSign, takeTwoDigits } from "./text-cursor.js";
import type { TimeRecord } from "./time-record.js";

/** The designator of UTC in `ParsedDateTime.offset`. */
export const UTC_DESIGNATOR = "Z";

/** An ISO Date-Time Parse Record. `offset` is the UTC offset as written, "Z", or "" where there is none. */
interface ParsedDateTime<ParsedISODate = ISODate | undefined> {
  readonly date: ParsedISODate;
  readonly time: TimeRecord | undefined;
  readonly offset: string;
  readonly annotations: ParsedAnnotations;
}

/** A Parse Record that has a date. */
export type ParsedDate = ParsedDateTime<ISODate>;

/** DateYear. */
function takeYear(cursor: TextCursor): number | undefined {
  const sign = takeSign(cursor);
  if (sign === 0) return takeDigits(cursor, 4);
  const year = takeDigits(cursor, 6);
  if (year === undefined || (year === 0 && sign < 0)) return undefined;
  return sign * year;
}

/** Date. */
function takeDate(cursor: TextCursor): ISODate | undefined {
  const year = takeYear(cursor);
  if (year === undefined) return undefined;
  const extended = takeCharacter(cursor, "-");
  const month = takeDigits(cursor, 2);
  if (month === undefined || !takeSeparator(cursor, "-", extended)) return undefined;
  const day = takeDigits(cursor, 2);
  if (day === undefined) return undefined;
  const date = { year, month, day };
  return isValidISODate(date) ? date : undefined;
}

/** The first day of the month that `text` names as a DateSpecYearMonth. */
function parseYearMonth(text: string): ISODate | undefined {
  const cursor = { text, position: 0 };
  const year = takeYear(cursor);
  if (year === undefined) return undefined;
  takeCharacter(cursor, "-");
  const month = takeTwoDigits(cursor, 1, 12);
  return month === undefined || !atEnd(cursor) ? undefined : { year, month, day: 1 };
}

/** The date in 1972, a leap year, that `text` names as a DateSpecMonthDay. */
function parseMonthDay(text: string): ISODate | undefined {
  const cursor = { text, position: 0 };
  if (takeCharacter(cursor, "-") && !takeCharacter(cursor, "-")) return undefined;
  const month = takeDigits(cursor, 2);
  if (month === undefined) return undefined;
  takeCharacter(cursor, "-");
  const day = takeDigits(cursor, 2);
  if (day === undefined || !atEnd(cursor)) return undefined;
  const date = { year: 1972, month, day };
  return isValidISODate(date) ? date : undefined;
}

/** Time DateTimeUTCOffset? and the annotations up to the end, after the date if there is one. */
function parseTimeAndRest<ParsedISODate>(
  cursor: TextCursor,
  date: ParsedISODate,
): ParsedDateTime<ParsedISODate> | undefined {
  const time = takeTime(cursor, 60);
  if (time === undefined) return undefined;
  const start = cursor.position;
  let offset = "";
  if (takeCharacter(cursor, UTC_DESIGNATOR)) {
    offset = UTC_DESIGNATOR;
  } else if (takeUTCOffset(cursor) !== undefined) {
    offset = sliceText(cursor.text, start, cursor.position);
  } else if (cursor.position !== start) {
    return undefined;
  }
  const annotations = takeAnnotations(cursor);
  return annotations === undefined ? undefined : { date, time, offset, annotations };
}

/** The part of `text` before its annotations. */
function withoutAnnotations(text: string): string {
  const end = indexOf(text, "[");
  return end < 0 ? text : sliceText(text, 0, end);
}

/** AnnotatedTime. Without its designator, a time that could be a month and day or a year and month is an error. */
function parseAnnotatedTime(text: string): ParsedDateTime | undefined {
  const cursor = { text, position: 0 };
  takeCharacter(cursor, "T");
  const parsed = parseTimeAndRest(cursor, undefined);
  if (parsed === undefined || parsed.offset === UTC_DESIGNATOR) return undefined;
  const timeText = withoutAnnotations(text);
  const isAmbiguous = parseYearMonth(timeText) !== undefined || parseMonthDay(timeText) !== undefined;
  return isAmbiguous ? undefined : parsed;
}

/** AnnotatedDateTime, with or without a time. */
function parseAnnotatedDateTime(text: string): ParsedDate | undefined {
  const cursor = { text, position: 0 };
  const date = takeDate(cursor);
  if (date === undefined) return undefined;
  if (takeCharacter(cursor, "T") || takeCharacter(cursor, " ")) return parseTimeAndRest(cursor, date);
  const annotations = takeAnnotations(cursor);
  return annotations === undefined ? undefined : { date, time: undefined, offset: "", annotations };
}

/** `date`, which `text` names without a year or a day, and the annotations: only the ISO 8601 calendar has a meaning. */
function parseRestOfPartialDate(text: string, date: ISODate | undefined): ParsedDate | undefined {
  if (date === undefined) return undefined;
  const annotations = takeAnnotations({ text, position: withoutAnnotations(text).length });
  if (annotations === undefined) return undefined;
  if (annotations.calendar !== "" && toLowercase(annotations.calendar) !== "iso8601") return undefined;
  return { date, time: undefined, offset: "", annotations };
}

/** AnnotatedYearMonth. */
function parseAnnotatedYearMonth(text: string): ParsedDate | undefined {
  return parseRestOfPartialDate(text, parseYearMonth(withoutAnnotations(text)));
}

/** AnnotatedMonthDay. */
function parseAnnotatedMonthDay(text: string): ParsedDate | undefined {
  return parseRestOfPartialDate(text, parseMonthDay(withoutAnnotations(text)));
}

/** ParseISODateTime with the goal TemporalTimeString, of whose result a PlainTime uses the time. */
export function parseTemporalTimeString(text: string): TimeRecord {
  let parsed = parseAnnotatedTime(text);
  if (parsed === undefined) parsed = parseAnnotatedDateTime(text);
  if (parsed === undefined || parsed.time === undefined || parsed.offset === UTC_DESIGNATOR) {
    throw rangeError(`${text} is not a valid ISO 8601 time`);
  }
  return parsed.time;
}

/**
 * ParseISODateTime with the goal TemporalDateTimeString. The designator of UTC needs a time zone annotation, and only
 * where `isZonedAllowed`.
 */
export function parseTemporalDateTimeString(text: string, isZonedAllowed: boolean): ParsedDate {
  const parsed = parseAnnotatedDateTime(text);
  if (
    parsed === undefined ||
    (parsed.offset === UTC_DESIGNATOR && !(isZonedAllowed && parsed.annotations.timeZone !== ""))
  ) {
    throw rangeError(`${text} is not a valid ISO 8601 date`);
  }
  return parsed;
}

/** ParseISODateTime with the goal TemporalYearMonthString. Without a day, the date is the first of the month. */
export function parseTemporalYearMonthString(text: string): ParsedDate {
  const partial = parseAnnotatedYearMonth(text);
  return partial === undefined ? parseTemporalDateTimeString(text, false) : partial;
}

/** ParseISODateTime with the goal TemporalMonthDayString. Without a year, the date is in 1972. */
export function parseTemporalMonthDayString(text: string): ParsedDate {
  const partial = parseAnnotatedMonthDay(text);
  return partial === undefined ? parseTemporalDateTimeString(text, false) : partial;
}

/** A Parse Record of an exact time: `offsetNanoseconds` is 0 for the designator of UTC. */
export interface ParsedInstant {
  readonly date: ISODate;
  readonly time: TimeRecord;
  readonly offsetNanoseconds: number;
}

/** ParseISODateTime with the goal TemporalInstantString. */
export function parseTemporalInstantString(text: string): ParsedInstant {
  const parsed = parseAnnotatedDateTime(text);
  if (parsed === undefined || parsed.time === undefined || parsed.offset === "") {
    throw rangeError(`${text} is not a valid ISO 8601 date and time with a UTC offset`);
  }
  const offsetNanoseconds = parsed.offset === UTC_DESIGNATOR ? 0 : parseDateTimeUTCOffset(parsed.offset);
  return { date: parsed.date, time: parsed.time, offsetNanoseconds };
}

/** ParseISODateTime with all goals that a string for a time zone or a calendar may have. */
function parseAnyTemporalString(text: string): ParsedDateTime | undefined {
  let parsed: ParsedDateTime | undefined = parseAnnotatedDateTime(text);
  if (parsed === undefined) parsed = parseAnnotatedTime(text);
  if (parsed === undefined) parsed = parseAnnotatedYearMonth(text);
  if (parsed === undefined) parsed = parseAnnotatedMonthDay(text);
  return parsed;
}

/** ParseTemporalCalendarString: the calendar that a string of any Temporal type names, or else the string itself. */
export function parseTemporalCalendarString(text: string): string {
  const parsed = parseAnyTemporalString(text);
  if (parsed === undefined) return text;
  return parsed.annotations.calendar === "" ? "iso8601" : parsed.annotations.calendar;
}

/**
 * The second half of ParseTemporalTimeZoneString: the time zone identifier that a string of any Temporal type names, in
 * its annotation or else by its offset.
 */
export function parseTimeZoneOfDateTimeString(text: string): string {
  const parsed = parseAnyTemporalString(text);
  if (parsed !== undefined) {
    if (parsed.annotations.timeZone !== "") return parsed.annotations.timeZone;
    if (parsed.offset === UTC_DESIGNATOR) return "UTC";
    if (parsed.offset !== "") return parsed.offset;
  }
  throw rangeError(`${text} names no time zone`);
}
