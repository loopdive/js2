// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8886, #9092) Which operators answer a Number, whatever the checker says of them. Shared by the proof of number
 * parameters and the one of number keys, which differ in what they know of names, elements and calls.
 */
import { isNumericCompoundAssignment } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { yieldsOperandOrSum } from "./carrier-expression.js";
import { isBitwiseOperator, isNumericArithmeticOperator } from "./operand-admissibility.js";

export const SUMS: ReadonlySet<ts.SyntaxKind> = new Set([ts.SyntaxKind.PlusToken, ts.SyntaxKind.PlusEqualsToken]);

const UNSIGNED_SHIFTS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
]);

export interface OperandProofs {
  readonly isNumber: (operand: ts.Expression) => boolean;
  /** A Number or `undefined`: ToNumber makes a Number of it, and beside a BigInt it throws. */
  readonly isNumberOrMissing: (operand: ts.Expression) => boolean;
}

/** A literal or an operation that is a Number and no BigInt; not so for any other node. */
export function answersNumber(node: ts.Expression, { isNumber, isNumberOrMissing }: OperandProofs): boolean {
  if (ts.isNumericLiteral(node)) return true;
  if (ts.isPostfixUnaryExpression(node)) return isNumberOrMissing(node.operand);
  if (ts.isPrefixUnaryExpression(node)) {
    if (node.operator === ts.SyntaxKind.PlusToken) return true;
    return node.operator !== ts.SyntaxKind.ExclamationToken && isNumberOrMissing(node.operand);
  }
  if (!ts.isBinaryExpression(node)) return false;
  const { left, right } = node;
  const { kind } = node.operatorToken;
  if (UNSIGNED_SHIFTS.has(kind)) return true;
  // A BigInt beside a Number throws, so one operand decides.
  if (isNumericArithmeticOperator(kind) || isBitwiseOperator(kind) || isNumericCompoundAssignment(kind))
    return isNumberOrMissing(left) || isNumberOrMissing(right);
  if (SUMS.has(kind)) return isNumberOrMissing(left) && isNumberOrMissing(right);
  return yieldsOperandOrSum(node) && isNumber(left) && isNumber(right);
}
