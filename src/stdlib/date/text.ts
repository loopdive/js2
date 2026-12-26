// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8884) The texts of a valid time value, compiled by the compiler itself: `Date.prototype.toString`'s (ECMA-262
 * §21.4.4.41.4), its parts and `toUTCString`'s (#9406), those of `toLocaleString`
 * without Intl (#9605), and `toISOString`'s (§21.4.1.32). Local time is UTC, as for
 * every native Date.
 */
import {
  DATE_LOCALE_TEXTS,
  DATE_MONTH_ABBR,
  DATE_PART_TEXTS,
  DATE_WEEKDAY_ABBR,
} from "../../shared/contracts/date-components.js";
import { F64, I32, INT32, TEXT, TEXT_BUFFER, type LibraryEntry, type LibraryFunction } from "../library-function.js";
import {
  code,
  TEXT_COPY,
  TEXT_DIGITS,
  TEXT_FOUR_DIGITS,
  TEXT_NEW,
  TEXT_OF,
  TEXT_SET,
  TEXT_TWO_DIGITS,
} from "../text.js";
import { CIVIL_DATE } from "./calendar.js";

/** Four ASCII characters as the int32 `Date_fourUnits` writes. */
const four = (text: string): number => [...text].reduce((word, unit) => word * 128 + code(unit), 0);
/** The source that sets `word` to the name `index` selects, `first` the first one, with the space that follows it. */
const selectName = (index: string, first: number, names: readonly string[]): string => {
  if (names.length === 1) return `word = ${four(`${names[0]} `)};`;
  const half = names.length >> 1;
  const [low, high] = [names.slice(0, half), names.slice(half)];
  return `if (${index} < ${first + half}) { ${selectName(index, first, low)} } else { ${selectName(index, first + half, high)} }`;
};

/** Stores the four characters of `word` in `text` from `start` on. */
const FOUR_UNITS: LibraryFunction = {
  name: "Date_fourUnits",
  params: [TEXT_BUFFER, INT32, INT32],
  result: null,
  callees: [TEXT_SET],
  source: `
export function Date_fourUnits(text: unknown, start: number, word: number): void {
  Text_set(text, start, word >> 21);
  Text_set(text, start + 1, (word >> 14) & 127);
  Text_set(text, start + 2, (word >> 7) & 127);
  Text_set(text, start + 3, word & 127);
}
`,
};

/** Stores the two digits of `value` and then `unit` in `text` from `start` on. */
const PAIR: LibraryFunction = {
  name: "Date_pair",
  params: [TEXT_BUFFER, INT32, INT32, INT32],
  result: null,
  callees: [TEXT_SET, TEXT_TWO_DIGITS],
  source: `
export function Date_pair(text: unknown, start: number, value: number, unit: number): void {
  Text_twoDigits(text, start, value);
  Text_set(text, start + 2, unit);
}
`,
};

/** Stores `HH:mm:ss` of a time of day in seconds in `text` from `start` on, and then `unit`. */
const CLOCK: LibraryFunction = {
  name: "Date_clock",
  params: [TEXT_BUFFER, INT32, INT32, INT32],
  result: null,
  callees: [PAIR],
  source: `
export function Date_clock(text: unknown, start: number, seconds: number, unit: number): void {
  const minutes = (seconds / 60) | 0;
  const hours = (minutes / 60) | 0;
  Date_pair(text, start, hours, ${code(":")});
  Date_pair(text, start + 3, minutes - hours * 60, ${code(":")});
  Date_pair(text, start + 6, seconds - minutes * 60, unit);
}
`,
};

const ZONE = " GMT+0000 (Coordinated Universal Time)";
const LONGEST = "Www Mmm DD -YYYYYY HH:mm:ss".length + ZONE.length;

/**
 * Stores `Www Mmm DD YYYY HH:mm:ss GMT+0000 (Coordinated Universal Time)` in `text`, the year with a sign if negative
 * and 4 to 6 digits; answers where the zone starts.
 */
const WRITE_DATE: LibraryFunction = {
  name: "Date_write",
  params: [TEXT_BUFFER, F64],
  result: INT32,
  callees: [CIVIL_DATE, CLOCK, FOUR_UNITS, PAIR, TEXT_DIGITS, TEXT_SET],
  source: `
export function Date_write(text: unknown, time: number): number {
  const days = Math.floor(time / 86400000);
  const civil = Date_civilDate(days) | 0;
  const year = civil >> 9;
  const month = ((civil >> 5) & 15) | 0;
  // Day 0 was a Thursday, and ${7 * 2 ** 24} days more leave no day number negative.
  const day = (days + ${4 + 7 * 2 ** 24}) | 0;
  const weekday = (day - ((day / 7) | 0) * 7) | 0;
  let word = 0;
  ${selectName("weekday", 0, DATE_WEEKDAY_ABBR)}
  Date_fourUnits(text, 0, word);
  ${selectName("month", 1, DATE_MONTH_ABBR)}
  Date_fourUnits(text, 4, word);
  Date_pair(text, 8, civil & 31, ${code(" ")});
  Text_set(text, 11, ${code("-")});
  const size = Math.abs(year) | 0;
  let at = Text_digits(text, year < 0 ? 12 : 11, size, size < 10000 ? 4 : size < 100000 ? 5 : 6) | 0;
  Text_set(text, at, ${code(" ")});
  Date_clock(text, at + 1, (((time - days * 86400000) | 0) / 1000) | 0, 0);
  at = (at + 9) | 0;
${[...ZONE].map((unit, i) => `  Text_set(text, at + ${i}, ${code(unit)});`).join("\n")}
  return at;
}
`,
};

/** The whole text `Date_write` stores. */
export const DATE_TEXT: LibraryFunction = {
  name: "Date_text",
  params: [F64],
  result: TEXT,
  callees: [TEXT_NEW, TEXT_OF, WRITE_DATE],
  source: `
export function Date_text(time: number) {
  const text = Text_new(${LONGEST});
  const zone = Date_write(text, time) | 0;
  return Text_of(zone + ${ZONE.length}, 0, text);
}
`,
};

/** Where the year starts in `Date_write`'s text, and in the UTC text. */
const YEAR = "Www Mmm DD ".length;
const UTC_YEAR = "Www, DD Mmm ".length;
const CLOCK_LENGTH = "HH:mm:ss".length;

/**
 * (#9406) The text of the method at position `part` of {@link DATE_PART_TEXTS}: the day (§21.4.4.35) or the time of day
 * (§21.4.4.42) of `Date_write`'s text, or its fields as `Www, DD Mmm YYYY HH:mm:ss GMT` (§21.4.4.43).
 */
export const DATE_PART_TEXT: LibraryFunction = {
  name: "Date_partText",
  params: [F64, I32],
  result: TEXT,
  callees: [TEXT_COPY, TEXT_NEW, TEXT_OF, TEXT_SET, WRITE_DATE],
  source: `
export function Date_partText(time: number, part) {
  const text = Text_new(${LONGEST});
  const zone = Date_write(text, time) | 0;
  switch (part) {
    case ${DATE_PART_TEXTS.indexOf("toDateString")}:
      return Text_of(zone - ${CLOCK_LENGTH + 1}, 0, text);
    case ${DATE_PART_TEXTS.indexOf("toTimeString")}:
      return Text_of(${CLOCK_LENGTH + ZONE.length}, zone - ${CLOCK_LENGTH}, text);
    default: {
      const utc = Text_new(${LONGEST});
      // "Www", ", ", "DD " and "Mmm ".
      Text_copy(utc, 0, text, 0, 3);
      Text_set(utc, 3, ${code(",")});
      Text_set(utc, 4, ${code(" ")});
      Text_copy(utc, 5, text, 8, 3);
      Text_copy(utc, 8, text, 4, 4);
      // From the year on both texts are the same, up to the " GMT" the zone starts with.
      const rest = (zone + ${" GMT".length - YEAR}) | 0;
      Text_copy(utc, ${UTC_YEAR}, text, ${YEAR}, rest);
      return Text_of(rest + ${UTC_YEAR}, 0, utc);
    }
  }
}
`,
};

/** Stores the digits of `value` without a leading zero from `start` on, and then `unit`; answers where they end. */
const NUMBER: LibraryFunction = {
  name: "Date_number",
  params: [TEXT_BUFFER, INT32, INT32, INT32],
  result: INT32,
  callees: [TEXT_DIGITS, TEXT_SET],
  source: `
export function Date_number(text: unknown, start: number, value: number, unit: number): number {
  let count = 1;
  let rest = (value / 10) | 0;
  while (rest > 0) {
    count = (count + 1) | 0;
    rest = (rest / 10) | 0;
  }
  const end = Text_digits(text, start, value, count) | 0;
  Text_set(text, end, unit);
  return end + 1;
}
`,
};

const LOCALE_LONGEST = "MM/DD/YYYYYY, HH:mm:ss AM".length;

/**
 * (#9605) The text of the method at position `part` of {@link DATE_LOCALE_TEXTS}: `M/D/YYYY`, `h:mm:ss AM` or both with a
 * comma between. A year before 1 counts back from the year 1 BC, as in Intl, which shows no era unless asked.
 */
export const DATE_LOCALE_TEXT: LibraryFunction = {
  name: "Date_localeText",
  params: [F64, I32],
  result: TEXT,
  callees: [CIVIL_DATE, NUMBER, PAIR, TEXT_NEW, TEXT_OF, TEXT_SET],
  source: `
export function Date_localeText(time: number, part) {
  const text = Text_new(${LOCALE_LONGEST});
  const days = Math.floor(time / 86400000);
  let hasDate = 1;
  let hasTime = 1;
  switch (part) {
    case ${DATE_LOCALE_TEXTS.indexOf("toLocaleDateString")}: hasTime = 0; break;
    case ${DATE_LOCALE_TEXTS.indexOf("toLocaleTimeString")}: hasDate = 0; break;
  }
  let at = 0;
  if (hasDate === 1) {
    const civil = Date_civilDate(days) | 0;
    const year = civil >> 9;
    at = Date_number(text, 0, (civil >> 5) & 15, ${code("/")}) | 0;
    at = Date_number(text, at, civil & 31, ${code("/")}) | 0;
    at = Date_number(text, at, year > 0 ? year : 1 - year, ${code(",")}) | 0;
    if (hasTime === 0) return Text_of(at - 1, 0, text);
    Text_set(text, at, ${code(" ")});
    at = (at + 1) | 0;
  }
  const seconds = (((time - days * 86400000) | 0) / 1000) | 0;
  const minutes = (seconds / 60) | 0;
  const hours = (minutes / 60) | 0;
  const half = hours < 12 ? hours : (hours - 12) | 0;
  at = Date_number(text, at, half === 0 ? 12 : half, ${code(":")}) | 0;
  Date_pair(text, at, minutes - hours * 60, ${code(":")});
  Date_pair(text, at + 3, seconds - minutes * 60, ${code(" ")});
  Text_set(text, at + 6, hours < 12 ? ${code("A")} : ${code("P")});
  Text_set(text, at + 7, ${code("M")});
  return Text_of(at + 8, 0, text);
}
`,
};

const ISO_LONGEST = "+YYYYYY-MM-DDTHH:mm:ss.sssZ".length;

/** `YYYY-MM-DDTHH:mm:ss.sssZ`, with a sign and six digits for a year outside 0 to 9999. */
export const DATE_ISO_TEXT: LibraryEntry = {
  name: "Date_isoText",
  params: [F64],
  result: TEXT,
  callees: [CIVIL_DATE, CLOCK, PAIR, TEXT_DIGITS, TEXT_FOUR_DIGITS, TEXT_NEW, TEXT_OF, TEXT_SET],
  source: `
export function Date_isoText(time: number) {
  const text = Text_new(${ISO_LONGEST});
  const days = Math.floor(time / 86400000);
  const civil = Date_civilDate(days) | 0;
  const year = civil >> 9;
  let at = 0;
  if (year >= 0 && year < 10000) at = Text_fourDigits(text, 0, year) | 0;
  else {
    Text_set(text, 0, year < 0 ? ${code("-")} : ${code("+")});
    at = Text_digits(text, 1, Math.abs(year), 6) | 0;
  }
  Text_set(text, at, ${code("-")});
  Date_pair(text, at + 1, (civil >> 5) & 15, ${code("-")});
  Date_pair(text, at + 4, civil & 31, ${code("T")});
  const ms = (time - days * 86400000) | 0;
  const seconds = (ms / 1000) | 0;
  Date_clock(text, at + 7, seconds, ${code(".")});
  Text_digits(text, at + 16, ms - seconds * 1000, 3);
  Text_set(text, at + 19, ${code("Z")});
  return Text_of(at + 20, 0, text);
}
`,
};
