// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Expressions whose value is the same whenever they run. */
import type { Expression } from "./syntax.js";

/** Whether CPython knows the value before the program runs. */
export function isConstant(expression: Expression): boolean {
  switch (expression.kind) {
    case "int":
    case "float":
    case "bool":
    case "str":
    case "none":
      return true;
    case "negate":
      return isConstant(expression.operand);
    case "arithmetic":
      return isConstant(expression.left) && isConstant(expression.right);
    case "tuple":
      return expression.elements.every(isConstant);
    default:
      return false;
  }
}
