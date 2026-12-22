// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8504 — time zone identifiers and the RFC 9557 annotations that end an ISO 8601 string.
import { takeUTCOffset } from "./iso-time-parse.js";
import { type TextCursor, atEnd, isDigitCode, takeCharacter } from "./text-cursor.js";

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

/** The annotations that carry information: the identifiers as written, or "" where the annotation is absent. */
export interface ParsedAnnotations {
  readonly timeZone: string;
  readonly calendar: string;
}

/**
 * TimeZoneAnnotation? Annotations? up to the end of the text, with the rules of ParseISODateTime: an unknown annotation
 * must not be critical, and of several calendars, of which the first counts, none may be.
 */
export function takeAnnotations(cursor: TextCursor): ParsedAnnotations | undefined {
  let timeZone = "";
  let calendar = "";
  let calendars = 0;
  let hasCriticalCalendar = false;
  for (let isFirst = true; takeCharacter(cursor, "["); isFirst = false) {
    const critical = takeCharacter(cursor, "!");
    const end = cursor.text.indexOf("]", cursor.position);
    if (end < 0) return undefined;
    const annotation = cursor.text.slice(cursor.position, end);
    cursor.position = end + 1;
    if (isFirst && parseTimeZoneIdentifier(annotation) !== undefined) {
      timeZone = annotation;
      continue;
    }
    const equals = annotation.indexOf("=");
    if (equals < 0) return undefined;
    const key = annotation.slice(0, equals);
    const value = annotation.slice(equals + 1);
    if (!isAnnotationKey(key) || !isAnnotationValue(value)) return undefined;
    if (key !== "u-ca") {
      if (critical) return undefined;
      continue;
    }
    if (calendars === 0) calendar = value;
    calendars++;
    if (critical) hasCriticalCalendar = true;
  }
  return atEnd(cursor) && !(calendars > 1 && hasCriticalCalendar) ? { timeZone, calendar } : undefined;
}
