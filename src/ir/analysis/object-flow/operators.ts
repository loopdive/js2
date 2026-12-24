// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8839) Which operators give a boolean, and which give one of their operands.
import type ts from "typescript";
import { isComparisonResultOperator, isEqualityOperator, isStrictEqualityOperator } from "../operand-admissibility.js";
import { logicalAssignmentOperator, type ShortCircuitOperator } from "../../control-flow/logical-select.js";
import { isNullish, type Known } from "./known.js";
import { ts as api } from "../../../ts-api.js";

const { SyntaxKind } = api;

/** An operator whose result is true or false whatever its operands are. */
export const isTruth = (node: ts.Node): boolean =>
  (api.isBinaryExpression(node) && isComparisonResultOperator(node.operatorToken.kind)) ||
  (api.isPrefixUnaryExpression(node) && node.operator === SyntaxKind.ExclamationToken);

/** Whether an operator takes text or a number from an object, as its `toString` or `valueOf` gives it. */
export function convertsOperands(node: ts.BinaryExpression, left: Known, right: Known): boolean {
  const { kind } = node.operatorToken;
  if (kind === SyntaxKind.CommaToken || kind === SyntaxKind.InstanceOfKeyword) return false;
  if (shortCircuitOperator(node) || isStrictEqualityOperator(kind)) return false;
  // `o == null` and `o == p` compare the object itself.
  const isKept = ({ types, open }: Known): boolean =>
    !open && [...types].every((type) => typeof type !== "string" || isNullish(type));
  return !(isEqualityOperator(kind) && isKept(left) && isKept(right));
}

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
  if (api.isParenthesizedExpression(node)) return [node.expression];
  if (api.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse];
  if (!api.isBinaryExpression(node)) return undefined;
  const { kind } = node.operatorToken;
  if (kind === SyntaxKind.EqualsToken || kind === SyntaxKind.CommaToken) return [node.right];
  return shortCircuitOperator(node) && [node.left, node.right];
}
