// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — the reading position of the string parsers. A `take` function that does not find its text may leave the
// position moved, so a parser that wants to try something else starts again with a new cursor.
import { isDigit, isLowercaseLetter, toLowercase } from "../shared/ascii.js";

export interface TextCursor {
  readonly text: string;
  position: number;
}

export function atEnd(cursor: TextCursor): boolean {
  return cursor.position === cursor.text.length;
}

/** The character at the position, or "" at the end. A read beyond the end would ask `String.prototype`. */
function currentCharacter(cursor: TextCursor): string {
  return atEnd(cursor) ? "" : cursor.text[cursor.position]!;
}

export function atDigit(cursor: TextCursor): boolean {
  return isDigit(currentCharacter(cursor));
}

/** Accepts `character`, or its lower-case form: the designators of ISO 8601 may be written in either case. */
export function takeCharacter(cursor: TextCursor, character: string): boolean {
  const next = currentCharacter(cursor);
  if (next !== character && !(isLowercaseLetter(next) && next === toLowercase(character))) return false;
  cursor.position++;
  return true;
}

/** ASCIISign as 1 or -1, or 0 where there is none. */
export function takeSign(cursor: TextCursor): number {
  if (takeCharacter(cursor, "+")) return 1;
  return takeCharacter(cursor, "-") ? -1 : 0;
}

/** Exactly `count` digits as a number, or undefined. */
export function takeDigits(cursor: TextCursor, count: number): number | undefined {
  let value = 0;
  for (let taken = 0; taken < count; taken++) {
    if (!atDigit(cursor)) return undefined;
    value = value * 10 + +currentCharacter(cursor);
    cursor.position++;
  }
  return value;
}

/** Exactly two digits whose value lies between the bounds, or undefined. */
export function takeTwoDigits(cursor: TextCursor, minimum: number, maximum: number): number | undefined {
  const value = takeDigits(cursor, 2);
  return value !== undefined && value >= minimum && value <= maximum ? value : undefined;
}

export function atDecimalSeparator(cursor: TextCursor): boolean {
  const character = currentCharacter(cursor);
  return character === "." || character === ",";
}

/** TemporalDecimalFraction, at its separator: one to nine digits as billionths, or undefined. */
export function takeFraction(cursor: TextCursor): number | undefined {
  cursor.position++;
  if (!atDigit(cursor)) return undefined;
  let billionths = 0;
  let scale = 1e8;
  while (scale >= 1 && atDigit(cursor)) {
    billionths += +currentCharacter(cursor) * scale;
    scale /= 10;
    cursor.position++;
  }
  return billionths;
}
