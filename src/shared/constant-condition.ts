// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../ts-api.js";

/**
 * Evaluate a condition expression at compile time if possible.
 * Returns true/false for constant conditions, undefined if not constant.
 *
 * Handles:
 * - `"x" === "y"`, `"x" !== "y"` (string literal comparisons)
 * - `true`, `false` literals
 * - `!<constant>` (prefix logical not)
 * - `"x" == "y"`, `"x" != "y"` (loose equality on string literals)
 * - `&&` and `||` with constant operands
 */
export function evaluateConstantCondition(expr: ts.Expression): boolean | undefined {
  // Unwrap parentheses
  let e = expr;
  while (ts.isParenthesizedExpression(e)) e = e.expression;

  // Boolean literals: true, false
  if (e.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (e.kind === ts.SyntaxKind.FalseKeyword) return false;

  // Prefix !: negate a constant sub-expression
  if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) {
    const inner = evaluateConstantCondition(e.operand);
    return inner !== undefined ? !inner : undefined;
  }

  // Binary comparison of two string literals
  if (ts.isBinaryExpression(e)) {
    const left = unwrapParens(e.left);
    const right = unwrapParens(e.right);
    if (ts.isStringLiteral(left) && ts.isStringLiteral(right)) {
      const eq = left.text === right.text;
      switch (e.operatorToken.kind) {
        case ts.SyntaxKind.EqualsEqualsEqualsToken:
        case ts.SyntaxKind.EqualsEqualsToken:
          return eq;
        case ts.SyntaxKind.ExclamationEqualsEqualsToken:
        case ts.SyntaxKind.ExclamationEqualsToken:
          return !eq;
      }
    }
    // Logical && and || with constant operands
    if (e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
      const l = evaluateConstantCondition(e.left);
      if (l === false) return false;
      if (l === true) return evaluateConstantCondition(e.right);
    }
    if (e.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
      const l = evaluateConstantCondition(e.left);
      if (l === true) return true;
      if (l === false) return evaluateConstantCondition(e.right);
    }
  }

  return undefined;
}

function unwrapParens(e: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return e;
}
