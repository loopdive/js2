// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — the identifiers of the calendars. Only iso8601 has arithmetic; the others are accepted and kept as names.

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
  const lowercase = identifier.toLowerCase();
  if (lowercase === "ethiopic-amete-alem") return "ethioaa";
  if (lowercase === "islamicc") return "islamic-civil";
  if (!CALENDARS.includes(lowercase)) throw new RangeError(`${identifier} is not a calendar`);
  return lowercase;
}

/** The steps on `calendar` in every constructor that takes one: absent means iso8601, any other value is a String. */
export function toConstructorCalendar(calendar: unknown): string {
  if (calendar === undefined) return "iso8601";
  if (typeof calendar !== "string") throw new TypeError("calendar must be a string");
  return canonicalizeCalendar(calendar);
}
