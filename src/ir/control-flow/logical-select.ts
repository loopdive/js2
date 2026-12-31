// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The result selection of a short-circuiting `&&` / `||` (#1820) / `??` (#8384): one structured if/else whose
// right-operand arm alone runs the right operand's instructions.

import { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { irDynamic, irTypeEquals, irTypeIsBoolean, irVal } from "../core/types.js";
import { irBool } from "../numeric/boolean-brand.js";
import { irOperandFamily } from "../analysis/ir-operand-family.js";
import { nullishLeftDecides } from "../analysis/operand-admissibility.js";
import { joinArms, joinsOnCarrier } from "../dynamic/conditional-carrier-join.js";
import type { SlotStorage } from "../classes/sealed-shapes.js";
import { nullishTest } from "../classes/sealed-values.js";
import type { LaneResolver } from "../functions/function-object-lowering.js";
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
  const known = nullishTest(builder, value);
  if (known !== undefined) return known;
  const isUndefined = builder.emitTagTest(value, JS_TAG_IDS.Undefined);
  return builder.emitBinary("i32.or", isUndefined, builder.emitTagTest(value, JS_TAG_IDS.Null), irVal({ kind: "i32" }));
}

/** The logical assignments, and the short-circuiting operator each applies: `x ??= v` is `x ?? (x = v)`. */
const LOGICAL_ASSIGNMENT_OPERATORS = {
  [ts.SyntaxKind.AmpersandAmpersandEqualsToken]: ts.SyntaxKind.AmpersandAmpersandToken,
  [ts.SyntaxKind.BarBarEqualsToken]: ts.SyntaxKind.BarBarToken,
  [ts.SyntaxKind.QuestionQuestionEqualsToken]: ts.SyntaxKind.QuestionQuestionToken,
} as const;

export type ShortCircuitOperator = (typeof LOGICAL_ASSIGNMENT_OPERATORS)[keyof typeof LOGICAL_ASSIGNMENT_OPERATORS];

export function logicalAssignmentOperator(op: ts.SyntaxKind): ShortCircuitOperator | undefined {
  return LOGICAL_ASSIGNMENT_OPERATORS[op as keyof typeof LOGICAL_ASSIGNMENT_OPERATORS];
}

/** What {@link selectShortCircuit} asks of from-ast, in the lowering context `Cx` of the operand it asks about. */
export interface ShortCircuitHost<Cx> {
  /** ToBoolean of an operand. */
  truth(value: IrValueId, operand: ts.Expression, opName: string, cx: Cx): IrValueId;
  /** An operand as the dynamic value. */
  carrier(value: IrValueId, operand: ts.Expression, side: "left" | "right", opName: string, cx: Cx): IrValueId;
  /** The instructions of `lower`, which a branch may skip. */
  skippableBody(cx: Cx, lower: (arm: Cx) => void): IrInstr[];
}

/**
 * The value of `left op right`, `left` evaluated already; `right.lower` runs only where the result needs it. A common
 * operand representation stays, but for two raw objects ({@link joinsOnCarrier}), else both become the dynamic value,
 * which joins as the content that `held` names. In a "condition" the operands' truth stands for them.
 */
export function selectShortCircuit<
  Cx extends { readonly builder: IrFunctionBuilder; readonly resolver?: LaneResolver },
>(
  op: ShortCircuitOperator,
  left: { readonly source: ts.Expression; readonly value: IrValueId },
  right: { readonly source: ts.Expression; readonly lower: (arm: Cx) => IrValueId },
  cx: Cx,
  host: ShortCircuitHost<Cx>,
  held?: "condition" | SlotStorage,
): IrValueId {
  const { builder } = cx;
  const isCondition = held === "condition";
  const isNullish = op === ts.SyntaxKind.QuestionQuestionToken;
  const opName = ts.tokenToString(op)!;
  const leftType = builder.typeOf(left.value);
  if (isNullish && nullishLeftDecides(irOperandFamily(leftType, left.source))) return left.value;
  const leftCarrier = () => host.carrier(left.value, left.source, "left", opName, cx);
  const cond = isNullish ? emitNullishTest(builder, leftCarrier()) : host.truth(left.value, left.source, opName, cx);
  let rhs!: IrValueId;
  let mixed = false;
  const rhsBody = host.skippableBody(cx, (arm) => {
    rhs = right.lower(arm);
    const rightType = builder.typeOf(rhs);
    // Decides off the Prepared lane, and on it for a boolean beside an i32 number, which share a value type.
    const unlike = !irTypeEquals(leftType, rightType) || irTypeIsBoolean(leftType) !== irTypeIsBoolean(rightType);
    if (isCondition) rhs = host.truth(rhs, right.source, opName, arm);
    else if (unlike || joinsOnCarrier(cx.resolver, leftType, rightType)) {
      mixed = true;
      rhs = host.carrier(rhs, right.source, "right", opName, arm);
    }
  });
  // The left arm yields what is there already (the lowerer records it as a cross-block use).
  const leftArm = { body: [], value: isCondition ? cond : mixed ? leftCarrier() : left.value };
  const rightArm = { body: rhsBody, value: rhs };
  const type = isCondition ? irBool() : mixed ? irDynamic() : leftType;
  // `cond` is the truth of the left operand, its nullishness for `??`.
  const arms = op === ts.SyntaxKind.BarBarToken ? ([leftArm, rightArm] as const) : ([rightArm, leftArm] as const);
  return joinArms(builder, cond, arms, type, isCondition ? undefined : held);
}
