// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — the identifiers of the calendars. Only iso8601 has arithmetic; the others are accepted and kept as names.
import { toLowercase } from "../shared/ascii.js";
import { type PropertyBag, isObject } from "../shared/get-option.js";
import { getSlots, rangeError, typeError } from "../shared/intrinsics.js";
import { parseTemporalCalendarString } from "./iso-parse.js";
import { indexOf } from "../shared/lists.js";
import {
  plainDateSlots,
  plainDateTimeSlots,
  plainMonthDaySlots,
  plainYearMonthSlots,
  zonedDateTimeSlots,
} from "./slots.js";

/** AvailableCalendars, without the two aliases below. */
const CALENDARS = [
  "iso8601",
  "buddhist",
  "chinese",
  "coptic",
  "dangi",
  "ethioaa",
  "ethiopic",
  "gregory",
  "hebrew",
  "indian",
  "islamic-civil",
  "islamic-tbla",
  "islamic-umalqura",
  "japanese",
  "persian",
  "roc",
];

/** CanonicalizeCalendar. */
function canonicalizeCalendar(identifier: string): string {
  const lowercase = toLowercase(identifier);
  if (lowercase === "ethiopic-amete-alem") return "ethioaa";
  if (lowercase === "islamicc") return "islamic-civil";
  if (indexOf(CALENDARS, lowercase) < 0) throw rangeError(`${identifier} is not a calendar`);
  return lowercase;
}

/** The steps on `calendar` in every constructor that takes one: absent means iso8601, any other value is a String. */
export function toConstructorCalendar(calendar: unknown): string {
  if (calendar === undefined) return "iso8601";
  if (typeof calendar !== "string") throw typeError("calendar must be a string");
  return canonicalizeCalendar(calendar);
}

/** The calendar of the parsed annotation, where an absent one means iso8601. */
export function toAnnotatedCalendar(annotation: string): string {
  return annotation === "" ? "iso8601" : canonicalizeCalendar(annotation);
}

/** The slot [[Calendar]], or undefined for an object of a type without one. */
function getCalendarSlot(item: object): string | undefined {
  const dateSlots =
    getSlots(plainDateSlots, item) || getSlots(plainYearMonthSlots, item) || getSlots(plainMonthDaySlots, item);
  const slots = dateSlots || getSlots(plainDateTimeSlots, item) || getSlots(zonedDateTimeSlots, item);
  return slots === undefined ? undefined : slots.calendar;
}

/** ToTemporalCalendarIdentifier. */
export function toTemporalCalendarIdentifier(calendarLike: unknown): string {
  if (isObject(calendarLike)) {
    const calendar = getCalendarSlot(calendarLike);
    if (calendar !== undefined) return calendar;
  }
  if (typeof calendarLike !== "string") throw typeError("calendar must be a string or a Temporal object");
  return canonicalizeCalendar(parseTemporalCalendarString(calendarLike));
}

/** GetTemporalCalendarIdentifierWithISODefault. */
export function getTemporalCalendarIdentifierWithISODefault(item: PropertyBag): string {
  const slot = getCalendarSlot(item);
  if (slot !== undefined) return slot;
  const calendarLike = item.calendar;
  return calendarLike === undefined ? "iso8601" : toTemporalCalendarIdentifier(calendarLike);
}

/** Every calendar operation starts here: of the calendars, only iso8601 has arithmetic. */
export function requireISOCalendar(calendar: string): void {
  if (calendar !== "iso8601") throw rangeError(`the calendar ${calendar} is not supported`);
}
