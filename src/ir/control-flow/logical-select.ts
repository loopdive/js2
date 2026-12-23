// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The result selection of a short-circuiting `&&` / `||` (#1820) / `??` (#8384): one structured if/else whose
// right-operand arm alone runs the right operand's instructions.

import ts from "typescript";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { irVal, type IrType } from "../core/types.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";

/** A literal can select an arm without introducing a union with an unreachable value. */
export function literalLogicalTruth(expr: ts.Expression): boolean | undefined {
  if (ts.isStringLiteral(expr)) return expr.text.length !== 0;
  if (ts.isNumericLiteral(expr)) return Number(expr.text) !== 0;
  if (expr.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (expr.kind === ts.SyntaxKind.FalseKeyword || expr.kind === ts.SyntaxKind.NullKeyword) return false;
  return undefined;
}

/** Whether a `dynamic` value is `undefined` or `null`. */
export function emitNullishTest(builder: IrFunctionBuilder, value: IrValueId): IrValueId {
  const isUndefined = builder.emitTagTest(value, JS_TAG_IDS.Undefined);
  return builder.emitBinary("i32.or", isUndefined, builder.emitTagTest(value, JS_TAG_IDS.Null), irVal({ kind: "i32" }));
}

/**
 * Select on `cond`, the test of the left operand: its truth for `&&` and `||`, its nullishness for `??`. The right
 * operand is taken when it holds (`rightWhenHeld`: `&&`, `??`), else `lhs`; for `||` the reverse. The empty arm yields
 * the already-materialized `lhs` (the lowerer records it as a cross-block use, like `lowerNullish`'s else arm).
 */
export function emitLogicalSelect(
  builder: IrFunctionBuilder,
  rightWhenHeld: boolean,
  operands: { readonly cond: IrValueId; readonly lhs: IrValueId; readonly rhsBody: IrInstr[]; readonly rhs: IrValueId },
  resultType: IrType,
): IrValueId {
  const { cond, lhs, rhsBody, rhs } = operands;
  return rightWhenHeld
    ? builder.emitIfElse({ cond, then: rhsBody, thenValue: rhs, else: [], elseValue: lhs, resultType })
    : builder.emitIfElse({ cond, then: [], thenValue: lhs, else: rhsBody, elseValue: rhs, resultType });
}
