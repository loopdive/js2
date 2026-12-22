// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — conversions of a language value that every Temporal type shares.
import { abs, truncate } from "./mathematical.js";
import {
  plainDateSlots,
  plainDateTimeSlots,
  plainMonthDaySlots,
  plainTimeSlots,
  plainYearMonthSlots,
  zonedDateTimeSlots,
} from "./slots.js";

/** An object whose properties the specification reads by name. */
export type PropertyBag = Readonly<Record<string, unknown>>;

export function isObject(value: unknown): value is PropertyBag {
  return (typeof value === "object" && value !== null) || typeof value === "function";
}

/** `value`, or `fallback` where it is undefined. The Prepared path refuses `??` on a dynamic operand. */
export function valueOr<T>(value: T | undefined, fallback: T): T {
  return value === undefined ? fallback : value;
}

/** ToPrimitive. */
export function toPrimitive(input: unknown, preferredType: "number" | "string"): unknown {
  if (!isObject(input)) return input;
  const exotic = (input as { [Symbol.toPrimitive]?: unknown })[Symbol.toPrimitive];
  if (exotic !== undefined && exotic !== null) {
    if (typeof exotic !== "function") throw new TypeError("Symbol.toPrimitive is not a function");
    const result = exotic.call(input, preferredType);
    if (!isObject(result)) return result;
    throw new TypeError("Symbol.toPrimitive returned an object");
  }
  const names = preferredType === "string" ? ["toString", "valueOf"] : ["valueOf", "toString"];
  for (let index = 0; index < names.length; index++) {
    const method = input[names[index]!];
    if (typeof method !== "function") continue;
    const result = method.call(input);
    if (!isObject(result)) return result;
  }
  throw new TypeError("cannot convert an object to a primitive value");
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

/** ToPositiveIntegerWithTruncation. */
export function toPositiveIntegerWithTruncation(argument: unknown): number {
  const integer = toIntegerWithTruncation(argument);
  if (integer <= 0) throw new RangeError("expected a positive number");
  return integer;
}

/** ToIntegerIfIntegral. */
export function toIntegerIfIntegral(argument: unknown): number {
  const number = toFiniteNumber(argument);
  if (truncate(number) !== number) throw new RangeError("expected an integer");
  return number + 0;
}

/** The property `name` of `bag` through `convert`, or undefined where it is absent. */
export function readField(bag: PropertyBag, name: string, convert: (value: unknown) => number): number | undefined {
  const value = bag[name];
  return value === undefined ? undefined : convert(value);
}

/** IsPartialTemporalObject. */
export function isPartialTemporalObject(value: unknown): value is PropertyBag {
  if (!isObject(value)) return false;
  if (plainDateSlots.has(value) || plainYearMonthSlots.has(value) || plainMonthDaySlots.has(value)) return false;
  if (plainTimeSlots.has(value) || plainDateTimeSlots.has(value) || zonedDateTimeSlots.has(value)) return false;
  return value.calendar === undefined && value.timeZone === undefined;
}
