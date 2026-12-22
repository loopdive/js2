// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — ISO 8601 / RFC 9557 strings that hold a time (the goal TemporalTimeString), and time zone identifiers. Each
// `take` function parses one nonterminal at the cursor and answers undefined or false where the text does not match.
import { isValidISODate } from "./iso-calendar.js";
import { floor } from "./mathematical.js";
import {
  type TextCursor,
  atDecimalSeparator,
  atDigit,
  atEnd,
  isDigitCode,
  takeCharacter,
  takeDigits,
  takeFraction,
  takeSign,
  takeTwoDigits,
} from "./text-cursor.js";
import { type TimeRecord, nanosecondsSinceMidnight } from "./time-record.js";

/** `separator` where the representation is extended; in the basic form a digit follows at once. */
function takeSeparator(cursor: TextCursor, separator: string, extended: boolean): boolean {
  return extended ? takeCharacter(cursor, separator) : atDigit(cursor);
}

function createWholeMinute(hour: number, minute: number): TimeRecord {
  return { hour, minute, second: 0, millisecond: 0, microsecond: 0, nanosecond: 0 };
}

/** Time, and UTCOffset after its sign. Only a time may be a leap second (`lastSecond` is 60), which is read as 59. */
function takeTime(cursor: TextCursor, lastSecond: number): TimeRecord | undefined {
  const hour = takeTwoDigits(cursor, 0, 23);
  if (hour === undefined) return undefined;
  const extended = takeCharacter(cursor, ":");
  if (!extended && !atDigit(cursor)) return createWholeMinute(hour, 0);
  const minute = takeTwoDigits(cursor, 0, 59);
  if (minute === undefined) return undefined;
  if (!takeSeparator(cursor, ":", extended)) return createWholeMinute(hour, minute);
  const second = takeTwoDigits(cursor, 0, lastSecond);
  if (second === undefined) return undefined;
  const fraction = atDecimalSeparator(cursor) ? takeFraction(cursor) : 0;
  if (fraction === undefined) return undefined;
  return {
    hour,
    minute,
    second: Math.min(second, 59),
    millisecond: floor(fraction / 1e6),
    microsecond: floor(fraction / 1e3) % 1000,
    nanosecond: fraction % 1000,
  };
}

/** UTCOffset in nanoseconds. */
function takeUTCOffset(cursor: TextCursor): number | undefined {
  const sign = takeSign(cursor);
  if (sign === 0) return undefined;
  const time = takeTime(cursor, 59);
  return time === undefined ? undefined : sign * nanosecondsSinceMidnight(time);
}

/** DateYear. */
function takeYear(cursor: TextCursor): number | undefined {
  const sign = takeSign(cursor);
  if (sign === 0) return takeDigits(cursor, 4);
  const year = takeDigits(cursor, 6);
  if (year === undefined || (year === 0 && sign < 0)) return undefined;
  return sign * year;
}

/** Date. */
function takeDate(cursor: TextCursor): boolean {
  const year = takeYear(cursor);
  if (year === undefined) return false;
  const extended = takeCharacter(cursor, "-");
  const month = takeDigits(cursor, 2);
  if (month === undefined || !takeSeparator(cursor, "-", extended)) return false;
  const day = takeDigits(cursor, 2);
  return day !== undefined && isValidISODate({ year, month, day });
}

/** Whether `text` is a DateSpecYearMonth. */
function isYearMonth(text: string): boolean {
  const cursor = { text, position: 0 };
  if (takeYear(cursor) === undefined) return false;
  takeCharacter(cursor, "-");
  return takeTwoDigits(cursor, 1, 12) !== undefined && atEnd(cursor);
}

/** Whether `text`, which does not begin with "--", is a DateSpecMonthDay. */
function isMonthDay(text: string): boolean {
  const cursor = { text, position: 0 };
  const month = takeDigits(cursor, 2);
  if (month === undefined) return false;
  takeCharacter(cursor, "-");
  const day = takeDigits(cursor, 2);
  return day !== undefined && atEnd(cursor) && isValidISODate({ year: 1972, month, day });
}

function isAlphaCode(code: number): boolean {
  return (code >= 65 && code <= 90) || isLowercaseCode(code);
}

function isLowercaseCode(code: number): boolean {
  return code >= 97 && code <= 122;
}

/** TimeZoneIANAName: components separated by "/", each a TZLeadingChar and then TZChars. */
function isTimeZoneName(text: string): boolean {
  let atStart = true;
  for (let index = 0; index < text.length; index++) {
    const character = text.charAt(index);
    const code = text.charCodeAt(index);
    if (character === "/" && !atStart) {
      atStart = true;
      continue;
    }
    const leads = isAlphaCode(code) || character === "." || character === "_";
    if (!leads && (atStart || !(isDigitCode(code) || character === "-" || character === "+"))) return false;
    atStart = false;
  }
  return !atStart;
}

/** The longest offset that a time zone identifier can have, "+hh:mm". A longer one has seconds. */
const MINUTE_OFFSET_LENGTH = 6;

/** A Time Zone Identifier Parse Record: the offset of an offset time zone, and undefined for a name. */
export interface ParsedTimeZone {
  readonly offsetNanoseconds: number | undefined;
}

/** ParseTimeZoneIdentifier, or undefined where `identifier` is no TimeZoneIdentifier. */
export function parseTimeZoneIdentifier(identifier: string): ParsedTimeZone | undefined {
  if (isTimeZoneName(identifier)) return { offsetNanoseconds: undefined };
  const cursor = { text: identifier, position: 0 };
  const offsetNanoseconds = takeUTCOffset(cursor);
  if (offsetNanoseconds === undefined || !atEnd(cursor) || identifier.length > MINUTE_OFFSET_LENGTH) return undefined;
  return { offsetNanoseconds };
}

/** AnnotationKey. */
function isAnnotationKey(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (isLowercaseCode(code) || text.charAt(index) === "_") continue;
    if (index === 0 || !(isDigitCode(code) || text.charAt(index) === "-")) return false;
  }
  return text !== "";
}

/** AnnotationValue: letters and digits in components separated by "-". */
function isAnnotationValue(text: string): boolean {
  let atStart = true;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (isAlphaCode(code) || isDigitCode(code)) atStart = false;
    else if (text.charAt(index) === "-" && !atStart) atStart = true;
    else return false;
  }
  return !atStart;
}

/**
 * TimeZoneAnnotation? Annotations? up to the end of the text, with the rules of ParseISODateTime: an unknown annotation
 * must not be critical, and of several calendars none may be.
 */
function takeAnnotations(cursor: TextCursor): boolean {
  let calendars = 0;
  let hasCriticalCalendar = false;
  for (let isFirst = true; takeCharacter(cursor, "["); isFirst = false) {
    const critical = takeCharacter(cursor, "!");
    const end = cursor.text.indexOf("]", cursor.position);
    if (end < 0) return false;
    const annotation = cursor.text.slice(cursor.position, end);
    cursor.position = end + 1;
    if (isFirst && parseTimeZoneIdentifier(annotation) !== undefined) continue;
    const equals = annotation.indexOf("=");
    if (equals < 0) return false;
    const key = annotation.slice(0, equals);
    if (!isAnnotationKey(key) || !isAnnotationValue(annotation.slice(equals + 1))) return false;
    if (key !== "u-ca") {
      if (critical) return false;
      continue;
    }
    calendars++;
    if (critical) hasCriticalCalendar = true;
  }
  return atEnd(cursor) && !(calendars > 1 && hasCriticalCalendar);
}

/** Time DateTimeUTCOffset[~Z]?, of which the offset is checked and dropped. */
function takeTimeAndOffset(cursor: TextCursor): TimeRecord | undefined {
  const time = takeTime(cursor, 60);
  if (time === undefined) return undefined;
  const next = cursor.text.charAt(cursor.position);
  if ((next === "+" || next === "-") && takeUTCOffset(cursor) === undefined) return undefined;
  return time;
}

/** AnnotatedTime. Without its designator, a time that could be a month and day or a year and month is an error. */
function parseAnnotatedTime(text: string): TimeRecord | undefined {
  const cursor = { text, position: 0 };
  const hasDesignator = takeCharacter(cursor, "T");
  const time = takeTimeAndOffset(cursor);
  if (time === undefined) return undefined;
  const timeText = text.slice(0, cursor.position);
  if (!takeAnnotations(cursor)) return undefined;
  if (!hasDesignator && (isMonthDay(timeText) || isYearMonth(timeText))) return undefined;
  return time;
}

/** AnnotatedDateTime[~Zoned, +TimeRequired]. */
function parseAnnotatedDateTime(text: string): TimeRecord | undefined {
  const cursor = { text, position: 0 };
  if (!takeDate(cursor)) return undefined;
  if (!takeCharacter(cursor, "T") && !takeCharacter(cursor, " ")) return undefined;
  const time = takeTimeAndOffset(cursor);
  return time !== undefined && takeAnnotations(cursor) ? time : undefined;
}

/** ParseISODateTime with the goal TemporalTimeString, of whose result a PlainTime uses the time. */
export function parseTemporalTimeString(text: string): TimeRecord {
  let time = parseAnnotatedTime(text);
  if (time === undefined) time = parseAnnotatedDateTime(text);
  if (time === undefined) throw new RangeError(`${text} is not a valid ISO 8601 time`);
  return time;
}
