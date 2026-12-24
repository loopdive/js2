// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — formatting dates and times as ISO 8601 strings.
import { sliceText } from "../shared/intrinsics.js";
import type { ISODate } from "./iso-calendar.js";
import type { ISODateTime } from "./iso-date-time.js";
import { abs } from "../shared/mathematical.js";
import type { TimeRecord } from "./time-record.js";
import type { TimeUnit } from "./units.js";

/**
 * Digits after the decimal separator of the seconds, or one of the two constants below. These are numbers because the
 * Prepared path refuses a function that returns a number or a string.
 */
export type SecondsPrecision = number;
/** The precision ~auto~: as many digits as needed. */
export const AUTO_PRECISION = -1;
/** The precision ~minute~: no seconds. */
export const MINUTE_PRECISION = -2;

export interface SecondsStringPrecision {
  readonly precision: SecondsPrecision;
  readonly unit: TimeUnit;
  readonly increment: number;
}

/** ToSecondsStringPrecisionRecord. */
export function toSecondsStringPrecisionRecord(
  smallestUnit: TimeUnit | undefined,
  fractionalDigitCount: SecondsPrecision,
): SecondsStringPrecision {
  if (smallestUnit === "minute") return { precision: MINUTE_PRECISION, unit: "minute", increment: 1 };
  if (smallestUnit === "second") return { precision: 0, unit: "second", increment: 1 };
  if (smallestUnit === "millisecond") return { precision: 3, unit: "millisecond", increment: 1 };
  if (smallestUnit === "microsecond") return { precision: 6, unit: "microsecond", increment: 1 };
  if (smallestUnit === "nanosecond") return { precision: 9, unit: "nanosecond", increment: 1 };
  const precision = fractionalDigitCount;
  if (precision === AUTO_PRECISION) return { precision, unit: "nanosecond", increment: 1 };
  if (precision === 0) return { precision, unit: "second", increment: 1 };
  if (precision <= 3) return { precision, unit: "millisecond", increment: 10 ** (3 - precision) };
  if (precision <= 6) return { precision, unit: "microsecond", increment: 10 ** (6 - precision) };
  return { precision, unit: "nanosecond", increment: 10 ** (9 - precision) };
}

/** ToZeroPaddedDecimalString. */
export function toZeroPaddedDecimalString(value: number, minimumLength: number): string {
  let digits = `${value}`;
  while (digits.length < minimumLength) digits = "0" + digits;
  return digits;
}

/** FormatFractionalSeconds. */
export function formatFractionalSeconds(subSecondNanoseconds: number, precision: SecondsPrecision): string {
  if (precision === 0 || (precision === AUTO_PRECISION && subSecondNanoseconds === 0)) return "";
  const digits = toZeroPaddedDecimalString(subSecondNanoseconds, 9);
  let length = precision === AUTO_PRECISION ? 9 : precision;
  if (precision === AUTO_PRECISION) while (digits[length - 1] === "0") length--;
  return "." + sliceText(digits, 0, length);
}

/** TimeRecordToString, with FormatTimeString in it. */
export function timeRecordToString(time: TimeRecord, precision: SecondsPrecision): string {
  const minutes = toZeroPaddedDecimalString(time.hour, 2) + ":" + toZeroPaddedDecimalString(time.minute, 2);
  if (precision === MINUTE_PRECISION) return minutes;
  const subSecondNanoseconds = time.millisecond * 1e6 + time.microsecond * 1e3 + time.nanosecond;
  const seconds = toZeroPaddedDecimalString(time.second, 2);
  return minutes + ":" + seconds + formatFractionalSeconds(subSecondNanoseconds, precision);
}

/** PadISOYear. */
function padISOYear(year: number): string {
  if (year >= 0 && year <= 9999) return toZeroPaddedDecimalString(year, 4);
  return (year < 0 ? "-" : "+") + toZeroPaddedDecimalString(abs(year), 6);
}

/** CreateMonthCode for a month that is not a leap month. */
export function createMonthCode(month: number): string {
  return `M${toZeroPaddedDecimalString(month, 2)}`;
}

/** The ISO 8601 form of the year and month of a date. */
function isoYearMonthToString(date: ISODate): string {
  return `${padISOYear(date.year)}-${toZeroPaddedDecimalString(date.month, 2)}`;
}

/** The ISO 8601 form of the month and day of a date. */
function isoMonthDayToString(date: ISODate): string {
  return `${toZeroPaddedDecimalString(date.month, 2)}-${toZeroPaddedDecimalString(date.day, 2)}`;
}

/** The ISO 8601 form of a date. */
function isoDateToString(date: ISODate): string {
  return `${padISOYear(date.year)}-${isoMonthDayToString(date)}`;
}

/** ISODateTimeToString, without the calendar annotation. */
export function isoDateTimeToString(date: ISODate, time: TimeRecord, precision: SecondsPrecision): string {
  return `${isoDateToString(date)}T${timeRecordToString(time, precision)}`;
}

export type ShowCalendar = "auto" | "always" | "never" | "critical";

/** FormatCalendarAnnotation. */
export function formatCalendarAnnotation(calendar: string, showCalendar: ShowCalendar): string {
  if (showCalendar === "never" || (showCalendar === "auto" && calendar === "iso8601")) return "";
  return `[${showCalendar === "critical" ? "!" : ""}u-ca=${calendar}]`;
}

/** ISODateTimeToString. */
export function temporalDateTimeToString(
  dateTime: ISODateTime,
  calendar: string,
  precision: SecondsPrecision,
  showCalendar: ShowCalendar,
): string {
  return (
    isoDateTimeToString(dateTime.isoDate, dateTime.time, precision) + formatCalendarAnnotation(calendar, showCalendar)
  );
}

/** TemporalDateToString. */
export function temporalDateToString(date: ISODate, calendar: string, showCalendar: ShowCalendar): string {
  return isoDateToString(date) + formatCalendarAnnotation(calendar, showCalendar);
}

/** Whether the string of a year and month, or of a month and day, has the whole date: another calendar needs it. */
function showsReferenceDate(calendar: string, showCalendar: ShowCalendar): boolean {
  return showCalendar === "always" || showCalendar === "critical" || calendar !== "iso8601";
}

/** TemporalYearMonthToString. */
export function temporalYearMonthToString(date: ISODate, calendar: string, showCalendar: ShowCalendar): string {
  if (showsReferenceDate(calendar, showCalendar)) return temporalDateToString(date, calendar, showCalendar);
  return isoYearMonthToString(date);
}

/** TemporalMonthDayToString. */
export function temporalMonthDayToString(date: ISODate, calendar: string, showCalendar: ShowCalendar): string {
  if (showsReferenceDate(calendar, showCalendar)) return temporalDateToString(date, calendar, showCalendar);
  return isoMonthDayToString(date);
}
