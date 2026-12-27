// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { ts } from "../ts-api.js";
import { stripParens } from "./binding-writes.js";

/** `typeof operand == "tag"`. */
export interface TypeofComparison {
  readonly operand: ts.Expression;
  readonly tag: string;
  /** `!=` or `!==`. */
  readonly isNegated: boolean;
}

/** (#8986) The comparison of a `typeof` with a literal, in either order and also in parentheses. */
export function typeofComparison(expression: ts.Expression): TypeofComparison | undefined {
  const node = stripParens(expression);
  if (!ts.isBinaryExpression(node)) return undefined;
  const { kind } = node.operatorToken;
  const isNegated =
    kind === ts.SyntaxKind.ExclamationEqualsEqualsToken || kind === ts.SyntaxKind.ExclamationEqualsToken;
  if (!isNegated && kind !== ts.SyntaxKind.EqualsEqualsEqualsToken && kind !== ts.SyntaxKind.EqualsEqualsToken)
    return undefined;
  const [left, right] = [stripParens(node.left), stripParens(node.right)];
  const [probe, literal] = ts.isTypeOfExpression(left) ? [left, right] : [right, left];
  if (!ts.isTypeOfExpression(probe) || !ts.isStringLiteralLike(literal)) return undefined;
  return { operand: stripParens(probe.expression), tag: literal.text, isNegated };
}
