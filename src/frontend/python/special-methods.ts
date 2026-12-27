// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { PythonBody, PythonValue } from "./body.js";
import { SPECIAL_METHODS } from "./classes.js";
import type { PythonFunction } from "./module.js";
import { unboxed } from "./objects/conversions.js";
import type { Node } from "./syntax.js";
import { OBJECT, type ValueType } from "./types.js";

/** What the special method `callee` answers, which has to be of the type that Python needs. */
export function callSpecial(
  body: PythonBody,
  callee: PythonFunction,
  args: readonly PythonValue[],
  at: Node,
): PythonValue {
  const result = body.call(callee, args, at)!;
  return result.type === OBJECT
    ? unboxed(body, result, SPECIAL_METHODS.get(callee.definition.name) as ValueType, at)
    : result;
}
