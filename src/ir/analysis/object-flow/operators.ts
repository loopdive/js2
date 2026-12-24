// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8839) Which operators give a boolean, and which give one of their operands.
import { isComparisonResultOperator } from "../operand-admissibility.js";
import { logicalAssignmentOperator, type ShortCircuitOperator } from "../../control-flow/logical-select.js";
import { ts } from "../../../ts-api.js";

const { SyntaxKind } = ts;

/** An operator whose result is true or false whatever its operands are. */
export const isTruth = (node: ts.Node): boolean =>
  (ts.isBinaryExpression(node) && isComparisonResultOperator(node.operatorToken.kind)) ||
  (ts.isPrefixUnaryExpression(node) && node.operator === SyntaxKind.ExclamationToken);

/** `&&`, `||` or `??`, also where the operator assigns too. */
export function shortCircuitOperator({
  operatorToken: { kind },
}: ts.BinaryExpression): ShortCircuitOperator | undefined {
  switch (kind) {
    case SyntaxKind.AmpersandAmpersandToken:
    case SyntaxKind.BarBarToken:
    case SyntaxKind.QuestionQuestionToken:
      return kind;
    default:
      return logicalAssignmentOperator(kind);
  }
}

/** The expressions one of which gives `node` its value, or undefined where the value is a new one. */
export function valueSources(node: ts.Node): readonly ts.Expression[] | undefined {
  if (ts.isParenthesizedExpression(node)) return [node.expression];
  if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse];
  if (!ts.isBinaryExpression(node)) return undefined;
  const { kind } = node.operatorToken;
  if (kind === SyntaxKind.EqualsToken || kind === SyntaxKind.CommaToken) return [node.right];
  return shortCircuitOperator(node) && [node.left, node.right];
}
