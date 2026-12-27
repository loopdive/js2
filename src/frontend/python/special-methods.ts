// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { PythonBody, PythonValue } from "./body.js";
import { SPECIAL_METHODS } from "./classes.js";
import type { PythonFunction } from "./module.js";
import { boxed, unboxed } from "./objects/conversions.js";
import type { Node } from "./syntax.js";
import type { ValueType } from "./types.js";

/** What the special method `callee` answers, which has to be of the type that Python needs. */
export function callSpecial(
  body: PythonBody,
  callee: PythonFunction,
  args: readonly PythonValue[],
  at: Node,
): PythonValue {
  const result = body.call(callee, args, at)!;
  const wanted = SPECIAL_METHODS.get(callee.definition.name) as ValueType;
  return result.type === wanted ? result : unboxed(body, boxed(body, result, at), wanted, at);
}
