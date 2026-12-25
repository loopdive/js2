// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";

/** What `v++` or `v--` adds to its operand; `undefined` for any other expression. */
export function stepOf(node: ts.Node): number | undefined {
  if (!ts.isPrefixUnaryExpression(node) && !ts.isPostfixUnaryExpression(node)) return undefined;
  if (node.operator === ts.SyntaxKind.PlusPlusToken) return 1;
  return node.operator === ts.SyntaxKind.MinusMinusToken ? -1 : undefined;
}
