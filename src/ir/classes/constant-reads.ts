// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9099, #9151) The names and properties that a program uses as constants, such as `var HELD = 4, NOT_HELD = ~HELD;`
 * and `Direction.FORWARD = 1;`: a number, a boolean or null that the only store gives, and that every read finds. A read
 * is then the value itself.
 */
import type { ts } from "../../ts-api.js";
import { ts as api } from "../../ts-api.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import type { FieldType } from "../analysis/object-flow/sealed-layouts.js";
import { onlyStored } from "../analysis/object-flow/steady.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";
import { irDynamic, irVal } from "../core/types.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { BOOLEAN } from "./sealed-shapes.js";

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

const LITERALS: ReadonlyMap<ts.SyntaxKind, Constant> = new Map<ts.SyntaxKind, Constant>([
  [SyntaxKind.NullKeyword, null],
  [SyntaxKind.TrueKeyword, true],
  [SyntaxKind.FalseKeyword, false],
]);

export type Constant = number | boolean | null;
export type ConstantRead = ts.Identifier | ts.PropertyAccessExpression;

export const isConstantRead = (expression: ts.Expression): expression is ConstantRead =>
  api.isIdentifier(expression) || api.isPropertyAccessExpression(expression);

/** What every such read gives, or undefined where it is not the same value or not known. */
export function constantReads(
  known: KnownTypes,
  typeOf: (expression: ts.Expression) => FieldType,
): (read: ConstantRead) => Constant | undefined {
  const values = new Map<ts.Expression, Constant | undefined>();
  const constantOf = (read: ConstantRead): Constant | undefined => {
    const { nullable } = typeOf(read);
    if (nullable === "undefined" || nullable === "both") return undefined;
    const stored = api.isIdentifier(read) ? known.onlyValue(read) : onlyStored(read, known);
    if (!stored) return undefined;
    if (!values.has(stored)) {
      values.set(stored, undefined); // for a name in its own initializer
      values.set(stored, evaluate(stored));
    }
    return values.get(stored);
  };
  const evaluate = (expression: ts.Expression): Constant | undefined => {
    if (api.isParenthesizedExpression(expression)) return evaluate(expression.expression);
    if (api.isNumericLiteral(expression)) return Number(expression.text);
    if (LITERALS.has(expression.kind)) return LITERALS.get(expression.kind);
    if (isConstantRead(expression)) return constantOf(expression);
    if (api.isPrefixUnaryExpression(expression)) {
      const operand = evaluate(expression.operand);
      if (operand !== undefined && expression.operator === SyntaxKind.ExclamationToken) return !operand;
      return typeof operand === "number" ? UNARY.get(expression.operator)?.(operand) : undefined;
    }
    if (!api.isBinaryExpression(expression)) return undefined;
    const [left, right] = [evaluate(expression.left), evaluate(expression.right)];
    if (typeof left !== "number" || typeof right !== "number") return undefined;
    return BINARY.get(expression.operatorToken.kind)?.(left, right);
  };
  return constantOf;
}

const EXTERNREF = irVal({ kind: "externref" });

export function emitConstant(builder: IrFunctionBuilder, value: Constant): IrValueId {
  if (typeof value === "number") return builder.emitConst({ kind: "f64", value }, irVal({ kind: "f64" }));
  if (value !== null) return builder.emitConst({ kind: "bool", value }, BOOLEAN);
  return builder.emitBox(builder.emitConst({ kind: "null", ty: EXTERNREF }, EXTERNREF), irDynamic(JS_TAG_IDS.Null));
}
