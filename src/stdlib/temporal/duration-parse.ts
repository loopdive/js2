// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — ISO 8601 duration strings (the goal TemporalDurationString).
import { toIntegerWithTruncation } from "./abstract-ops.js";
import type { DurationRecord } from "./duration-record.js";
import { rangeError, sliceText } from "./intrinsics.js";
import { floor } from "./mathematical.js";
import {
  type TextCursor,
  atDecimalSeparator,
  atDigit,
  atEnd,
  takeCharacter,
  takeFraction,
  takeSign,
} from "./text-cursor.js";
import { splitSubSecond } from "./time-record.js";

/** The designators in the order in which they may occur: first those of the date part, then those of the time part. */
const DESIGNATORS = "YMWDHMS";
const DATE_DESIGNATORS = 4;

/** The amount before each designator. */
type Amounts = [number, number, number, number, number, number, number];

/** The seconds in one hour, minute and second. Only these units may have a fraction. */
const SECONDS_PER_TIME_UNIT = [3600, 60, 1];

/**
 * One part of the string: at least one component, their designators in order from position `index` up to `end`. Stores
 * each amount at its designator's position. Answers the fraction of the last component in nanoseconds, or undefined where
 * the text does not match. A fraction ends the string.
 */
function takeComponents(cursor: TextCursor, amounts: Amounts, index: number, end: number): number | undefined {
  let next = index;
  do {
    const start = cursor.position;
    while (atDigit(cursor)) cursor.position++;
    if (start === cursor.position) return undefined;
    const digits = sliceText(cursor.text, start, cursor.position);
    const hasFraction = atDecimalSeparator(cursor);
    const billionths = hasFraction ? takeFraction(cursor) : 0;
    while (next < end && !takeCharacter(cursor, DESIGNATORS[next]!)) next++;
    if (next === end || billionths === undefined) return undefined;
    amounts[next] = toIntegerWithTruncation(digits);
    if (hasFraction) {
      const isAllowed = next >= DATE_DESIGNATORS && atEnd(cursor);
      return isAllowed ? billionths * SECONDS_PER_TIME_UNIT[next - DATE_DESIGNATORS]! : undefined;
    }
    next++;
  } while (atDigit(cursor));
  return 0;
}

/** The duration of `amounts` and of a fraction below one hour, spread over the units below the one it belongs to. */
function toSignedDuration(sign: number, amounts: Amounts, fraction: number): DurationRecord {
  const { millisecond, microsecond, nanosecond } = splitSubSecond(fraction);
  return {
    years: sign * amounts[0],
    months: sign * amounts[1],
    weeks: sign * amounts[2],
    days: sign * amounts[3],
    hours: sign * amounts[4],
    minutes: sign * (amounts[5] + floor(fraction / 6e10)),
    seconds: sign * (amounts[6] + (floor(fraction / 1e9) % 60)),
    milliseconds: sign * millisecond,
    microseconds: sign * microsecond,
    nanoseconds: sign * nanosecond,
  };
}

function parseDuration(text: string): DurationRecord | undefined {
  const cursor = { text, position: 0 };
  const sign = takeSign(cursor) || 1;
  if (!takeCharacter(cursor, "P")) return undefined;
  const amounts: Amounts = [0, 0, 0, 0, 0, 0, 0];
  if (!takeCharacter(cursor, "T")) {
    if (takeComponents(cursor, amounts, 0, DATE_DESIGNATORS) === undefined) return undefined;
    if (atEnd(cursor)) return toSignedDuration(sign, amounts, 0);
    if (!takeCharacter(cursor, "T")) return undefined;
  }
  const fraction = takeComponents(cursor, amounts, DATE_DESIGNATORS, DESIGNATORS.length);
  return fraction === undefined || !atEnd(cursor) ? undefined : toSignedDuration(sign, amounts, fraction);
}

/** ParseTemporalDurationString. The caller creates the duration, which checks its range. */
export function parseTemporalDurationString(text: string): DurationRecord {
  const duration = parseDuration(text);
  if (duration === undefined) throw rangeError(`${text} is not a valid ISO 8601 duration`);
  return duration;
}
