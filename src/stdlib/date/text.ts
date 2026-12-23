// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8884) The texts of a valid time value, compiled by the compiler itself: `Date.prototype.toString`'s (ECMA-262
 * §21.4.4.41.4) and `toISOString`'s (§21.4.1.32). Local time is UTC, as for every native Date.
 */
import { DATE_MONTH_ABBR, DATE_WEEKDAY_ABBR } from "../../shared/contracts/date-components.js";
import { F64, INT32, TEXT, TEXT_BUFFER, type LibraryEntry, type LibraryFunction } from "../library-function.js";
import { TEXT_DIGITS, TEXT_FOUR_DIGITS, TEXT_NEW, TEXT_OF, TEXT_SET } from "../text.js";
import { CIVIL_DATE } from "./calendar.js";

const code = (text: string): number => text.charCodeAt(0);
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
  callees: [TEXT_SET],
  source: `
export function Date_pair(text: unknown, start: number, value: number, unit: number): void {
  const tens = (value / 10) | 0;
  Text_set(text, start, tens + ${code("0")});
  Text_set(text, start + 1, value - tens * 10 + ${code("0")});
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

/** `Www Mmm DD YYYY HH:mm:ss GMT+0000 (Coordinated Universal Time)`, the year with a sign if negative and 4 to 6 digits. */
export const DATE_TEXT: LibraryFunction = {
  name: "Date_text",
  params: [F64],
  result: TEXT,
  callees: [CIVIL_DATE, CLOCK, FOUR_UNITS, PAIR, TEXT_DIGITS, TEXT_FOUR_DIGITS, TEXT_NEW, TEXT_OF, TEXT_SET],
  source: `
export function Date_text(time: number) {
  const text = Text_new(${LONGEST});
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
  Date_clock(text, at + 1, ((time - days * 86400000) | 0) / 1000, 0);
  at = (at + 9) | 0;
${[...ZONE].map((unit, i) => `  Text_set(text, at + ${i}, ${code(unit)});`).join("\n")}
  return Text_of(at + ${ZONE.length}, 0, text);
}
`,
};

const ISO_LONGEST = "+YYYYYY-MM-DDTHH:mm:ss.sssZ".length;

/** `YYYY-MM-DDTHH:mm:ss.sssZ` of the fields in `Date.UTC`'s order, with a sign and six digits for a year outside 0 to 9999. */
export const DATE_ISO_TEXT: LibraryEntry = {
  name: "Date_isoText",
  params: [F64, F64, F64, F64, F64, F64, F64],
  result: TEXT,
  callees: [CLOCK, PAIR, TEXT_DIGITS, TEXT_FOUR_DIGITS, TEXT_NEW, TEXT_OF, TEXT_SET],
  source: `
export function Date_isoText(
  year: number, month: number, date: number, hours: number, minutes: number, seconds: number, ms: number
) {
  const text = Text_new(${ISO_LONGEST});
  let at = 0;
  if (year >= 0 && year < 10000) at = Text_fourDigits(text, 0, year) | 0;
  else {
    Text_set(text, 0, year < 0 ? ${code("-")} : ${code("+")});
    at = Text_digits(text, 1, Math.abs(year), 6) | 0;
  }
  Text_set(text, at, ${code("-")});
  Date_pair(text, at + 1, month + 1, ${code("-")});
  Date_pair(text, at + 4, date, ${code("T")});
  Date_clock(text, at + 7, (hours * 60 + minutes) * 60 + seconds, ${code(".")});
  Text_digits(text, at + 16, ms, 3);
  Text_set(text, at + 19, ${code("Z")});
  return Text_of(at + 20, 0, text);
}
`,
};
