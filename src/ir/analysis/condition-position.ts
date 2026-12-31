// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { outermostParenthesized } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { isStrictEqualityOperator } from "./operand-admissibility.js";

/** Strict equality consumes the operand without conversion and passes on only a boolean. */
export function isStrictEqualityOperand(expr: ts.Expression): boolean {
  const parent = outermostParenthesized(expr).parent;
  return ts.isBinaryExpression(parent) && isStrictEqualityOperator(parent.operatorToken.kind);
}

/** The test of an `if`, a loop or a conditional expression. */
export function isConditionOf(use: ts.Expression, parent: ts.Node): boolean {
  return (
    ((ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) &&
      parent.expression === use) ||
    (ts.isForStatement(parent) && parent.condition === use) ||
    (ts.isConditionalExpression(parent) && parent.condition === use)
  );
}

/** Whether the value of `expr` is only asked for its truth: by `!`, a condition, or a `&&` or `||` only so asked. */
export function asksOnlyTruth(expr: ts.Expression): boolean {
  const use = outermostParenthesized(expr);
  const parent = use.parent;
  if (ts.isPrefixUnaryExpression(parent)) return parent.operator === ts.SyntaxKind.ExclamationToken;
  if (isConditionOf(use, parent)) return true;
  return (
    ts.isBinaryExpression(parent) &&
    (parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
      parent.operatorToken.kind === ts.SyntaxKind.BarBarToken) &&
    asksOnlyTruth(parent)
  );
}
