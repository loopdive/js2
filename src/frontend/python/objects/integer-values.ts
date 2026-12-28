// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Which values are integers of any length (`integers.ts`), and these as an `int`. It needs no code for objects. */
import type { PythonBody, PythonValue } from "../body.js";
import { isNaNumber } from "../numbers.js";
import { INTEGER, isNumeric } from "../types.js";

export const isInteger = ({ type }: PythonValue): boolean => type === INTEGER;
export const isNumber = (value: PythonValue): boolean => isInteger(value) || isNumeric(value.type);

/** An `int`, or a value that is no integer, as the operations on numbers take it: a long integer is none. */
export const asInt = (value: PythonValue): PythonValue => (isInteger(value) ? { ...value, type: "int" } : value);

/** Whether nothing says that the integer is short. */
export const canBeLong = (value: PythonValue): boolean => isInteger(value) && !value.range;

/** `value` as an `int` if it is an integer. A long one raises an exception with the message of `failure`. */
export function shortInteger(body: PythonBody, value: PythonValue, failure = "_integer_too_long"): PythonValue {
  if (canBeLong(value)) body.failIf(isNaNumber(body, value.id), failure);
  return asInt(value);
}
