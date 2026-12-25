// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9515 — what the getters of the types with a date return: the fields of CalendarISOToDate, each for itself.
import {
  type CalendarDay,
  type CalendarYear,
  daysInYear,
  firstDayOfMonth,
  fromEpochDays,
  hasLeapMonths,
  monthCodeAt,
} from "./calendars/calendar-system.js";
import { findEraOfDate, toEraYear } from "./calendars/eras.js";
import { type Calendar, findCalendar } from "./calendars/registry.js";
import {
  type ISODate,
  isLeapYear,
  isoDateToEpochDays,
  isoDayOfWeek,
  isoDayOfYear,
  isoDaysInMonth,
  isoDaysInYear,
  isoWeekOfYear,
} from "./iso-calendar.js";
import { type MonthCode, createMonthCode } from "./month-code.js";
import type { PlainDateSlots } from "./slots.js";

function toCalendarDay({ system }: Calendar, isoDate: ISODate): CalendarDay {
  return fromEpochDays(system, isoDateToEpochDays(isoDate));
}

/** The date in its calendar. The fields of an ISO date are those of the calendar iso8601. */
export function dateOf({ isoDate, calendar }: PlainDateSlots): CalendarDay {
  const other = findCalendar(calendar);
  return other === undefined ? isoDate : toCalendarDay(other, isoDate);
}

/** The year of the date in a calendar other than iso8601. */
function yearRecordOf(calendar: Calendar, isoDate: ISODate): CalendarYear {
  return calendar.system.yearAt(toCalendarDay(calendar, isoDate).year);
}

export function eraOf({ isoDate, calendar }: PlainDateSlots): string | undefined {
  const other = findCalendar(calendar);
  if (other === undefined) return undefined;
  const era = findEraOfDate(other.eras, toCalendarDay(other, isoDate));
  return era === undefined ? undefined : era.name;
}

export function eraYearOf({ isoDate, calendar }: PlainDateSlots): number | undefined {
  const other = findCalendar(calendar);
  if (other === undefined) return undefined;
  const date = toCalendarDay(other, isoDate);
  const era = findEraOfDate(other.eras, date);
  return era === undefined ? undefined : toEraYear(era, date.year);
}

export function monthCodeOf({ isoDate, calendar }: PlainDateSlots): MonthCode {
  const other = findCalendar(calendar);
  if (other === undefined) return createMonthCode(isoDate.month);
  return monthCodeAt(yearRecordOf(other, isoDate), toCalendarDay(other, isoDate).month);
}

/** Every calendar has the week of seven days that begins on Monday. */
export function dayOfWeekOf({ isoDate }: PlainDateSlots): number {
  return isoDayOfWeek(isoDate);
}

export function dayOfYearOf({ isoDate, calendar }: PlainDateSlots): number {
  const other = findCalendar(calendar);
  if (other === undefined) return isoDayOfYear(isoDate);
  return isoDateToEpochDays(isoDate) - yearRecordOf(other, isoDate).firstDay + 1;
}

/** Only iso8601 numbers its weeks. */
export function weekOfYearOf({ isoDate, calendar }: PlainDateSlots): number | undefined {
  return calendar === "iso8601" ? isoWeekOfYear(isoDate).week : undefined;
}

export function yearOfWeekOf({ isoDate, calendar }: PlainDateSlots): number | undefined {
  return calendar === "iso8601" ? isoWeekOfYear(isoDate).year : undefined;
}

export function daysInMonthOf({ isoDate, calendar }: PlainDateSlots): number {
  const other = findCalendar(calendar);
  if (other === undefined) return isoDaysInMonth(isoDate.year, isoDate.month);
  return yearRecordOf(other, isoDate).monthLengths[toCalendarDay(other, isoDate).month - 1]!;
}

export function daysInYearOf({ isoDate, calendar }: PlainDateSlots): number {
  const other = findCalendar(calendar);
  return other === undefined ? isoDaysInYear(isoDate.year) : daysInYear(yearRecordOf(other, isoDate));
}

export function monthsInYearOf({ isoDate, calendar }: PlainDateSlots): number {
  const other = findCalendar(calendar);
  return other === undefined ? 12 : yearRecordOf(other, isoDate).monthLengths.length;
}

/** A leap year has a month more than the others, or a day more in a calendar without leap months. */
export function inLeapYearOf({ isoDate, calendar }: PlainDateSlots): boolean {
  const other = findCalendar(calendar);
  if (other === undefined) return isLeapYear(isoDate.year);
  const year = yearRecordOf(other, isoDate);
  return hasLeapMonths(other.system) ? year.leapMonth !== 0 : daysInYear(year) > other.system.commonYear;
}
