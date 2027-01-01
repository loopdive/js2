// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8944) Which numbers are certainly an int32, and never -0: whole numbers the file spells, what a bit operation
// gives, and a counter that its loop keeps below another int32. A sum of two of them can be too large.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import { compoundBitwiseToken, i32LiteralValue, isBitwiseToken } from "../i32-slots.js";
import { INT32, isNumber, type Known, map, NUMBER, numeric } from "./known.js";

const { SyntaxKind } = api;

export const isOnlyInt32 = ({ types, open }: Known): boolean =>
  !open && types.size > 0 && [...types].every((type) => type === "int32");

export const literal = (node: ts.NumericLiteral): Known => (i32LiteralValue(node) === null ? NUMBER : INT32);

/** `-1`, which is an int32 where `-x` can be too large or -0. */
export const isNegativeInt32 = (node: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression): boolean =>
  node.operator === SyntaxKind.MinusToken && i32LiteralValue(node) !== null;

/** ToInt32 of an operand; a bigint stays one. */
export const toInt32 = (value: Known): Known => map(numeric(value), (type) => (isNumber(type) ? "int32" : type));

/** Whether whole numbers can give a fraction, or, as `>>>`, mostly a number above every int32. */
export const leavesWhole = ({ operatorToken: { kind } }: ts.BinaryExpression): boolean => LEAVES_WHOLE.has(kind);

const LEAVES_WHOLE: ReadonlySet<ts.SyntaxKind> = new Set([
  SyntaxKind.SlashToken,
  SyntaxKind.SlashEqualsToken,
  SyntaxKind.AsteriskAsteriskToken,
  SyntaxKind.AsteriskAsteriskEqualsToken,
  SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
  SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
]);

/** `>>>` gives an uint32, which `x >>> 1` and more keep small enough. */
export function isBitOperation({ operatorToken: { kind }, right }: ts.BinaryExpression): boolean {
  if (isBitwiseToken(kind) || compoundBitwiseToken(kind) !== undefined) return true;
  const isUnsigned =
    kind === SyntaxKind.GreaterThanGreaterThanGreaterThanToken ||
    kind === SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken;
  return isUnsigned && api.isNumericLiteral(right) && (Number(right.text) & 31) > 0;
}

/** Where a step of a counter goes: `i++` in `for (…; i < limit; i++)`, which the limit keeps from growing too large. */
export function limitOfStep(step: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression): ts.Expression | undefined {
  const { parent, operator, operand } = step;
  if (!api.isForStatement(parent) || parent.incrementor !== step) return undefined;
  const { condition } = parent;
  if (!condition || !api.isBinaryExpression(condition) || !api.isIdentifier(operand)) return undefined;
  const { left, right, operatorToken } = condition;
  const below = operator === SyntaxKind.PlusPlusToken ? SyntaxKind.LessThanToken : SyntaxKind.GreaterThanToken;
  const isBounded = operatorToken.kind === below && api.isIdentifier(left) && left.text === operand.text;
  return isBounded ? right : undefined;
}
