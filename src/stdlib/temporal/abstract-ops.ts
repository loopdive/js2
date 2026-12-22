// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — conversions of a language value that every Temporal type shares.
import { abs, truncate } from "./mathematical.js";
import { plainDateTimeSlots, plainTimeSlots, zonedDateTimeSlots } from "./slots.js";

/** An object whose properties the specification reads by name. */
export type PropertyBag = Readonly<Record<string, unknown>>;

export function isObject(value: unknown): value is PropertyBag {
  return (typeof value === "object" && value !== null) || typeof value === "function";
}

/** `value`, or `fallback` where it is undefined. The Prepared path refuses `??` on a dynamic operand. */
export function valueOr<T>(value: T | undefined, fallback: T): T {
  return value === undefined ? fallback : value;
}

/** ToNumber, which `+` is, so that a Symbol and a BigInt throw; then a RangeError unless the number is finite. */
function toFiniteNumber(argument: unknown): number {
  const number = +(argument as number);
  if (!(abs(number) < Infinity)) throw new RangeError("expected a finite number");
  return number;
}

/** ToIntegerWithTruncation. `+ 0` turns -0 into 0. */
export function toIntegerWithTruncation(argument: unknown): number {
  return truncate(toFiniteNumber(argument)) + 0;
}

/** ToIntegerIfIntegral. */
export function toIntegerIfIntegral(argument: unknown): number {
  const number = toFiniteNumber(argument);
  if (truncate(number) !== number) throw new RangeError("expected an integer");
  return number + 0;
}

/** IsPartialTemporalObject. */
export function isPartialTemporalObject(value: unknown): value is PropertyBag {
  if (!isObject(value)) return false;
  if (plainTimeSlots.has(value) || plainDateTimeSlots.has(value) || zonedDateTimeSlots.has(value)) return false;
  return value.calendar === undefined && value.timeZone === undefined;
}
