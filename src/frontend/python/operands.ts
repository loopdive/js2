// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The values of an operation that None does not have: the program asks while it runs and raises Python's error. Without
 * the option `objects` it has to ask itself, as type checkers want it. What takes any value (`hasAny`) asks on its own.
 */
import type { PythonBody, PythonValue } from "./body.js";
import { textConstant } from "./constants.js";
import { isMissing, isOptionalValue, NONE, unboxed } from "./optionals.js";
import { mixedType, plain } from "./mixed-members.js";
import type { Node } from "./syntax.js";
import { fullNameOf, nameOfType } from "./type-names.js";
import { isAny } from "./unions.js";

/** What raises Python's error in the prelude: for `<` and its siblings, and for arithmetic. */
type OperatorFailure = "_no_order" | "_no_operation";

/** What `value` is if it is not None, for which `raise` raises an exception; a number or a text for a member that is one. */
function presentOr(body: PythonBody, value: PythonValue, raise: () => void): PythonValue {
  if (mixedType(value.type)) return plain(body, value, raise);
  if (!body.objects || !isOptionalValue(value) || isAny(value.type) || value.type.nothing !== NONE) return value;
  body.rarely(isMissing(body, value), raise);
  return unboxed(body, value);
}

/** The only value of an operation. For None, the function `failure` of the prelude raises the error. */
export const required = (body: PythonBody, value: PythonValue, failure: string, ...about: string[]): PythonValue =>
  presentOr(body, value, () => body.runPrelude(failure, ...about.map((text) => textConstant(body, text))));

/** Both values of `operator`. */
export function requiredForOperator(
  body: PythonBody,
  failure: OperatorFailure,
  operator: string,
  values: readonly [PythonValue, PythonValue],
  at: Node,
): readonly [PythonValue, PythonValue] {
  const present = (value: PythonValue): PythonValue =>
    presentOr(body, value, () => raiseForOperator(body, failure, operator, values, at));
  return [present(values[0]), present(values[1])];
}

/** Raise what Python raises for `left operator right` between values of types that have no such operator. */
export function raiseForOperator(
  body: PythonBody,
  failure: OperatorFailure,
  operator: string,
  [left, right]: readonly [PythonValue, PythonValue],
  at: Node,
): void {
  const name = (value: PythonValue): PythonValue => nameOfType(body, value, at, fullNameOf);
  body.runPrelude(failure, textConstant(body, operator), name(left), name(right));
}
