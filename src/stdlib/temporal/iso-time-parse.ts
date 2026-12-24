// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8504 — the parts of an ISO 8601 string that tell a time: Time and UTCOffset. Each `take` function parses one
// nonterminal at the cursor and answers undefined where the text does not match.
import { rangeError } from "../shared/intrinsics.js";
import { min } from "../shared/mathematical.js";
import {
  type TextCursor,
  atDecimalSeparator,
  atDigit,
  atEnd,
  takeCharacter,
  takeFraction,
  takeSign,
  takeTwoDigits,
} from "./text-cursor.js";
import { type TimeRecord, nanosecondsSinceMidnight, splitSubSecond } from "./time-record.js";

/** `separator` where the representation is extended; in the basic form a digit follows at once. */
export function takeSeparator(cursor: TextCursor, separator: string, extended: boolean): boolean {
  return extended ? takeCharacter(cursor, separator) : atDigit(cursor);
}

function createWholeMinute(hour: number, minute: number): TimeRecord {
  return { hour, minute, second: 0, millisecond: 0, microsecond: 0, nanosecond: 0 };
}

/** Time, and UTCOffset after its sign. Only a time may be a leap second (`lastSecond` is 60), which is read as 59. */
export function takeTime(cursor: TextCursor, lastSecond: number): TimeRecord | undefined {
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
  const { millisecond, microsecond, nanosecond } = splitSubSecond(fraction);
  return { hour, minute, second: min(second, 59), millisecond, microsecond, nanosecond };
}

/** UTCOffset in nanoseconds. */
export function takeUTCOffset(cursor: TextCursor): number | undefined {
  const sign = takeSign(cursor);
  if (sign === 0) return undefined;
  const time = takeTime(cursor, 59);
  return time === undefined ? undefined : sign * nanosecondsSinceMidnight(time);
}

/** ParseDateTimeUTCOffset. */
export function parseDateTimeUTCOffset(text: string): number {
  const cursor = { text, position: 0 };
  const offset = takeUTCOffset(cursor);
  if (offset === undefined || !atEnd(cursor)) throw rangeError(`${text} is not a UTC offset`);
  return offset;
}
