// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8839) Which operators give a boolean, and which give one of their operands.
import type ts from "typescript";
import { isComparisonResultOperator, isEqualityOperator, isStrictEqualityOperator } from "../operand-admissibility.js";
import { logicalAssignmentOperator, type ShortCircuitOperator } from "../../control-flow/logical-select.js";
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { isNullish, type Known } from "./known.js";
import { ts as api } from "../../../ts-api.js";

const { SyntaxKind } = api;

/** An operator whose result is true or false whatever its operands are. */
export const isTruth = (node: ts.Node): boolean =>
  (api.isBinaryExpression(node) && isComparisonResultOperator(node.operatorToken.kind)) ||
  (api.isPrefixUnaryExpression(node) && node.operator === SyntaxKind.ExclamationToken);

/** `+` or `+=`. */
export const isPlus = ({ operatorToken: { kind } }: ts.BinaryExpression): boolean =>
  kind === SyntaxKind.PlusToken || kind === SyntaxKind.PlusEqualsToken;

/** (#9117) Whether instances can be its operands: not for `text += o`, which has several ways to append to a name. */
export const takesAddends = (node: ts.BinaryExpression): boolean =>
  isPlus(node) &&
  (node.operatorToken.kind === SyntaxKind.PlusToken || !api.isIdentifier(skipOuterExpressions(node.left)));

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
