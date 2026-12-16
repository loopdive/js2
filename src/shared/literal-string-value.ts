// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../ts-api.js";

/** Fold only string literals, parentheses, and string-only additions. None evaluate user code. */
export function constantStringValue(expr: ts.Expression): string | undefined {
  let node = expr;
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = constantStringValue(node.left);
    const right = constantStringValue(node.right);
    if (left !== undefined && right !== undefined) return left + right;
  }
  return undefined;
}
