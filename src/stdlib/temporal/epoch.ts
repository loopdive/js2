// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — exact times: nanoseconds since the epoch, up to 8.64e21 in magnitude. They are held as a time duration (whole
// seconds and nanoseconds within the second), and BigInt occurs only in this module.
import { toPrimitive } from "./abstract-ops.js";
import { bigInt, rangeError, sliceText, typeError } from "../shared/intrinsics.js";
import { type ISODate, isoDateToEpochDays } from "./iso-calendar.js";
import { toZeroPaddedDecimalString } from "./iso-format.js";
import { abs, floor, max, modulo } from "../shared/mathematical.js";
import { type RoundingMode, roundNumberToIncrement } from "./rounding.js";
import { type TimeDuration, addTimeDuration, createTimeDuration, negateTimeDuration } from "./time-duration.js";
import { type TimeRecord, nanosecondsSinceMidnight } from "./time-record.js";
import { NANOSECONDS_PER_DAY, SECONDS_PER_DAY, type TimeUnit, nanosecondsPerUnit } from "./units.js";

export type EpochNanoseconds = TimeDuration;

/** The last second of the 10^8 days on each side of the epoch. */
export const MAXIMUM_EPOCH_SECONDS = 8.64e12;

/** IsValidEpochNanoseconds. */
function isValidEpochNanoseconds(epoch: EpochNanoseconds): boolean {
  const seconds = abs(epoch.seconds);
  return seconds < MAXIMUM_EPOCH_SECONDS || (seconds === MAXIMUM_EPOCH_SECONDS && epoch.nanoseconds === 0);
}

function requireValidEpochNanoseconds(epoch: EpochNanoseconds): EpochNanoseconds {
  if (!isValidEpochNanoseconds(epoch)) throw rangeError("epoch nanoseconds are out of range");
  return epoch;
}

/** The digits of a nanosecond count that are below one second. */
const FRACTION_DIGITS = 9;

/** ToBigInt. The function BigInt accepts a Number too. */
function toBigInt(value: unknown): bigint {
  const primitive = toPrimitive(value, "number");
  if (typeof primitive === "number") throw typeError("cannot convert a number to a BigInt");
  return bigInt(primitive as bigint);
}

/** ToBigInt and IsValidEpochNanoseconds. The digits are split as text: the Prepared path has no BigInt arithmetic. */
export function toEpochNanoseconds(value: unknown): EpochNanoseconds {
  const text = `${toBigInt(value)}`;
  const direction = sliceText(text, 0, 1) === "-" ? -1 : 1;
  const start = direction < 0 ? 1 : 0;
  const point = max(text.length - FRACTION_DIGITS, start);
  return requireValidEpochNanoseconds({
    seconds: direction * +sliceText(text, start, point) + 0,
    nanoseconds: direction * +sliceText(text, point, text.length) + 0,
  });
}

/** The BigInt of an exact time, joined as text for the same reason. */
export function epochNanosecondsToBigInt(epoch: EpochNanoseconds): bigint {
  const prefix = epoch.seconds < 0 || epoch.nanoseconds < 0 ? "-" : "";
  return bigInt(prefix + abs(epoch.seconds) + toZeroPaddedDecimalString(abs(epoch.nanoseconds), FRACTION_DIGITS));
}

/** The exact time `milliseconds` after the epoch. */
export function epochMillisecondsToNanoseconds(milliseconds: number): EpochNanoseconds {
  const rest = milliseconds % 1e3;
  return requireValidEpochNanoseconds({ seconds: (milliseconds - rest) / 1e3, nanoseconds: rest * 1e6 });
}

/** The [[EpochMilliseconds]] of an exact time: the milliseconds are rounded down. */
export function epochNanosecondsToMilliseconds(epoch: EpochNanoseconds): number {
  return epoch.seconds * 1e3 + floor(epoch.nanoseconds / 1e6) + 0;
}

/** GetUTCEpochNanoseconds. The result can be up to a day out of range. */
export function getUTCEpochNanoseconds(date: ISODate, time: TimeRecord): EpochNanoseconds {
  return createTimeDuration(isoDateToEpochDays(date) * SECONDS_PER_DAY, nanosecondsSinceMidnight(time));
}

/** The valid exact time of a wall-clock time that is `offsetNanoseconds` ahead of UTC. */
export function getOffsetEpochNanoseconds(
  date: ISODate,
  time: TimeRecord,
  offsetNanoseconds: number,
): EpochNanoseconds {
  const local = getUTCEpochNanoseconds(date, time);
  return requireValidEpochNanoseconds(createTimeDuration(local.seconds, local.nanoseconds - offsetNanoseconds));
}

/** AddInstant. */
export function addInstant(epoch: EpochNanoseconds, duration: TimeDuration): EpochNanoseconds {
  return requireValidEpochNanoseconds(addTimeDuration(epoch, duration));
}

/** TimeDurationFromEpochNanosecondsDifference. */
export function timeDurationFromEpochDifference(one: EpochNanoseconds, two: EpochNanoseconds): TimeDuration {
  return addTimeDuration(one, negateTimeDuration(two));
}

/**
 * RoundTemporalInstant. Only the part within a block of two days is rounded, as if positive. The increment divides a day,
 * so it goes into the block an even number of times, and "half-even" sees the parity of the whole quotient.
 */
export function roundTemporalInstant(
  epoch: EpochNanoseconds,
  increment: number,
  unit: TimeUnit,
  roundingMode: RoundingMode,
): EpochNanoseconds {
  const inBlock = (epoch.seconds % (2 * SECONDS_PER_DAY)) * 1e9 + epoch.nanoseconds;
  const quantity = modulo(inBlock, 2 * NANOSECONDS_PER_DAY);
  const rounded = roundNumberToIncrement(quantity, increment * nanosecondsPerUnit(unit), roundingMode);
  return createTimeDuration(epoch.seconds, epoch.nanoseconds + (rounded - quantity));
}
