// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The two values of an operator that has no meaning for None. */
import type { PythonBody, PythonValue } from "./body.js";
import { textConstant } from "./constants.js";
import { isMissing, isOptionalValue, NONE, unboxed } from "./optionals.js";
import type { Node } from "./syntax.js";
import { nameOfType } from "./type-names.js";

/** What raises Python's error in the prelude: for `<` and its siblings, and for arithmetic. */
type Failure = "_no_order" | "_no_operation";

/** Raise what Python raises for `left operator right` between values of types that have no such operator. */
export function raiseForOperator(
  body: PythonBody,
  failure: Failure,
  operator: string,
  [left, right]: readonly [PythonValue, PythonValue],
  at: Node,
): void {
  body.runPrelude(failure, textConstant(body, operator), nameOfType(body, left, at), nameOfType(body, right, at));
}

/** `values` without what lets them be None, as `required` does it for one value. */
export function requiredForOperator(
  body: PythonBody,
  failure: Failure,
  operator: string,
  values: readonly [PythonValue, PythonValue],
  at: Node,
): readonly [PythonValue, PythonValue] {
  if (!body.objects) return values;
  const present = (value: PythonValue): PythonValue => {
    if (!isOptionalValue(value) || value.type.nothing !== NONE) return value;
    body.rarely(isMissing(body, value), () => raiseForOperator(body, failure, operator, values, at));
    return unboxed(body, value);
  };
  return [present(values[0]), present(values[1])];
}
