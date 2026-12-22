// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — exact times: nanoseconds since the epoch, up to 8.64e21 in magnitude. They are held as a time duration (whole
// seconds and nanoseconds within the second), and BigInt occurs only in this module.
import { abs } from "./mathematical.js";
import type { TimeDuration } from "./time-duration.js";

export type EpochNanoseconds = TimeDuration;

/** The last second of the 10^8 days on each side of the epoch. */
const MAXIMUM_EPOCH_SECONDS = 8.64e12;

/** IsValidEpochNanoseconds. */
function isValidEpochNanoseconds(epoch: EpochNanoseconds): boolean {
  const seconds = abs(epoch.seconds);
  return seconds < MAXIMUM_EPOCH_SECONDS || (seconds === MAXIMUM_EPOCH_SECONDS && epoch.nanoseconds === 0);
}

/** The digits of a nanosecond count that are below one second. */
const FRACTION_DIGITS = 9;

/**
 * ToBigInt. The function BigInt differs from it only where a Number is reached: a Number itself throws here, but an
 * object that converts to a Number is accepted, because the Prepared path does not compile BigInt.asIntN yet.
 */
function toBigInt(value: unknown): bigint {
  if (typeof value === "number") throw new TypeError("cannot convert a number to a BigInt");
  return BigInt(value as bigint);
}

/** ToBigInt and IsValidEpochNanoseconds. The digits are split as text: the Prepared path has no BigInt arithmetic. */
export function toEpochNanoseconds(value: unknown): EpochNanoseconds {
  const text = `${toBigInt(value)}`;
  const sign = text.startsWith("-") ? -1 : 1;
  const digits = sign < 0 ? text.slice(1) : text;
  const epoch = {
    seconds: sign * Number(digits.slice(0, -FRACTION_DIGITS)) + 0,
    nanoseconds: sign * Number(digits.slice(-FRACTION_DIGITS)) + 0,
  };
  if (!isValidEpochNanoseconds(epoch)) throw new RangeError("epoch nanoseconds are out of range");
  return epoch;
}
