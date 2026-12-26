// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9515 — month codes. Inside the library a code is a number that sorts like the text: twice the number of the month, and
// one more for a leap month. "M05" is 10 and "M05L" is 11.
import { isDigit } from "../shared/ascii.js";
import { rangeError, sliceText } from "../shared/intrinsics.js";
import { toZeroPaddedDecimalString } from "./iso-format.js";

export type MonthCode = number;

export function createMonthCode(month: number, isLeap = false): MonthCode {
  return month * 2 + (isLeap ? 1 : 0);
}

export function monthOfCode(code: MonthCode): number {
  return (code - (code % 2)) / 2;
}

export function isLeapMonthCode(code: MonthCode): boolean {
  return code % 2 === 1;
}

/** The form that a program sees: "M", two digits and, for a leap month, "L". */
export function monthCodeToString(code: MonthCode): string {
  return `M${toZeroPaddedDecimalString(monthOfCode(code), 2)}${isLeapMonthCode(code) ? "L" : ""}`;
}

/** ParseMonthCode. */
export function parseMonthCode(text: string): MonthCode {
  const isLeap = text.length === 4 && text[3] === "L";
  if (isLeap || text.length === 3) {
    if (text[0] === "M" && isDigit(text[1]!) && isDigit(text[2]!) && text !== "M00") {
      return createMonthCode(+sliceText(text, 1, 3), isLeap);
    }
  }
  throw rangeError(`${text} is not a month code`);
}
