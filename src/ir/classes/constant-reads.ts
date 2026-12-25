// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9099, #9151) The names and properties that a program uses as constants, such as `var HELD = 4, NOT_HELD = ~HELD;`
 * and `Direction.FORWARD = 1;`: a number that the only store gives, and that every read finds. A read is then the
 * number itself.
 */
import type { ts } from "../../ts-api.js";
import { ts as api } from "../../ts-api.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import type { FieldType } from "../analysis/object-flow/sealed-layouts.js";
import { onlyStored } from "../analysis/object-flow/steady.js";

const { SyntaxKind } = api;

const UNARY: ReadonlyMap<ts.SyntaxKind, (value: number) => number> = new Map([
  [SyntaxKind.MinusToken, (value) => -value],
  [SyntaxKind.TildeToken, (value) => ~value],
]);

const BINARY: ReadonlyMap<ts.SyntaxKind, (left: number, right: number) => number> = new Map([
  [SyntaxKind.PlusToken, (left, right) => left + right],
  [SyntaxKind.MinusToken, (left, right) => left - right],
  [SyntaxKind.AsteriskToken, (left, right) => left * right],
  [SyntaxKind.BarToken, (left, right) => left | right],
  [SyntaxKind.AmpersandToken, (left, right) => left & right],
  [SyntaxKind.LessThanLessThanToken, (left, right) => left << right],
]);

export type ConstantRead = ts.Identifier | ts.PropertyAccessExpression;

/** The number that every such read gives, or undefined where it is not the same one or not known. */
export function constantReads(
  known: KnownTypes,
  typeOf: (expression: ts.Expression) => FieldType,
): (read: ConstantRead) => number | undefined {
  const values = new Map<ts.Expression, number | undefined>();
  const constantOf = (read: ConstantRead): number | undefined => {
    const { kind, nullable } = typeOf(read);
    if (nullable !== "never" || (kind !== "int32" && kind !== "number")) return undefined;
    const stored = api.isIdentifier(read) ? known.onlyValue(read) : onlyStored(read, known);
    if (!stored) return undefined;
    if (!values.has(stored)) {
      values.set(stored, undefined); // for a name in its own initializer
      values.set(stored, evaluate(stored));
    }
    return values.get(stored);
  };
  const evaluate = (expression: ts.Expression): number | undefined => {
    if (api.isParenthesizedExpression(expression)) return evaluate(expression.expression);
    if (api.isNumericLiteral(expression)) return Number(expression.text);
    if (api.isIdentifier(expression) || api.isPropertyAccessExpression(expression)) return constantOf(expression);
    if (api.isPrefixUnaryExpression(expression)) {
      const operand = evaluate(expression.operand);
      return operand === undefined ? undefined : UNARY.get(expression.operator)?.(operand);
    }
    if (!api.isBinaryExpression(expression)) return undefined;
    const [left, right] = [evaluate(expression.left), evaluate(expression.right)];
    if (left === undefined || right === undefined) return undefined;
    return BINARY.get(expression.operatorToken.kind)?.(left, right);
  };
  return constantOf;
}
