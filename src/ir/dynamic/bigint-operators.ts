// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8349) The front end's operators over an operand the checker types with a BigInt member, on the Prepared lane:
 * the operator's helper over both operands on the carrier, which the dynamic-value legalization expands with a BigInt
 * arm (`program/dynamic-numeric-operators.ts`, `program/dynamic-comparisons.ts`). The typed lowering of these
 * operators reads ToNumber, which a BigInt has none of; `+` and equality already take the carrier there. Any other
 * operator, and any other lane, keeps the refusal (`bigint-operand-refusal.ts`).
 */
import { isDiscardedValue } from "../analysis/i32-slots.js";
import { ts } from "../../ts-api.js";
import { irBool } from "../numeric/boolean-brand.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { NUMBER_REPRESENTATION_HELPER } from "../program/dynamic-realm-calls.js";
import {
  carrierOperand,
  onPreparedDynamicLane,
  type FunctionObjectLoweringHost,
  type LaneResolver,
} from "../functions/function-object-lowering.js";
import {
  isBigIntCarryingOperator,
  isToNumericBinary,
  isToNumericPrefixOperator,
} from "../analysis/operand-admissibility.js";
import {
  NUMERIC_OPERATORS,
  RELATIONAL_OPERATORS,
  UNARY_NUMERIC_OPERATORS,
} from "../../shared/contracts/dynamic-operator-helpers.js";
import {
  refuseBigIntDynamicOperand,
  someBigIntOperand,
  type BigIntOperandPredicate,
} from "./bigint-operand-refusal.js";

interface BigIntRouteContext {
  readonly resolver?: NonNullable<LaneResolver> & {
    isBigIntOperand?: BigIntOperandPredicate;
    holdsBigInts?(): boolean;
    readonly mayBeBigInt?: (operand: ts.Expression) => boolean;
    readonly mayAnswerBigInt?: (left: ts.Expression, right: ts.Expression) => boolean;
  };
  readonly unselected?: boolean;
  readonly funcName: string;
}

/**
 * Whether the dynamic `operator` over these operands takes the BigInt route: the Prepared lane's legalization
 * implements the operator, and an operand may be a BigInt. That is an operand the checker types with a BigInt member,
 * or (#8378) `mayMeetBigInt`, the provenance's answer, by which the operator's result is stored too. An operand typed
 * BigInt without that route is refused.
 */
function takesBigIntRoute(
  cx: BigIntRouteContext,
  operator: ts.SyntaxKind,
  mayMeetBigInt: boolean,
  ...operands: readonly ts.Expression[]
): boolean {
  const carrying = onPreparedDynamicLane(cx.resolver) && isBigIntCarryingOperator(operator);
  // Asked before the operands' types: the checker types everything below an operand again at every level of a chain.
  if (carrying && mayMeetBigInt) return true;
  if (!someBigIntOperand(cx.resolver?.isBigIntOperand, ...operands)) return false;
  if (!carrying) refuseBigIntDynamicOperand(cx, ...operands);
  return true;
}

/** (#8378) The provenance's answers of the operand of a unary operator, and of the operands of a binary numeric one. */
const mayBeBigInt = (cx: BigIntRouteContext, operand: ts.Expression): boolean =>
  cx.resolver?.mayBeBigInt?.(operand) === true;
const mayAnswerBigInt = (cx: BigIntRouteContext, left: ts.Expression, right: ts.Expression): boolean =>
  cx.resolver?.mayAnswerBigInt?.(left, right) === true;

/**
 * (#8896) Whether `node` is a numeric operator over operands that cannot make it a BigInt. The checker types `x * x`
 * of an untyped `x` as `any`, but it is a Number, and its lowering answers one.
 */
export function operatorAnswersNumber(cx: BigIntRouteContext, node: ts.Expression): boolean {
  const isBigIntOperand = cx.resolver?.isBigIntOperand;
  if (ts.isPrefixUnaryExpression(node))
    return (
      isToNumericPrefixOperator(node.operator) &&
      !mayBeBigInt(cx, node.operand) &&
      !someBigIntOperand(isBigIntOperand, node.operand)
    );
  return (
    isToNumericBinary(node) &&
    !mayAnswerBigInt(cx, node.left, node.right) &&
    !someBigIntOperand(isBigIntOperand, node.left, node.right)
  );
}

/**
 * (#8378) ToNumber of `operand` (unary `+`): on the Prepared lane a BigInt's is the legalization's TypeError; any
 * other lane has no BigInt value and refuses an operand the checker types as one.
 */
export function refuseBigIntToNumber(cx: BigIntRouteContext, operand: ts.Expression): void {
  if (!onPreparedDynamicLane(cx.resolver)) refuseBigIntDynamicOperand(cx, operand);
}

/** (#8378) The carrier `value` as the f64 a parameter or a result is represented by, where the source converts nothing. */
export function numberRepresentation(cx: BigIntRouteContext, value: IrValueId, builder: IrFunctionBuilder): IrValueId {
  return cx.resolver?.holdsBigInts?.() === true
    ? builder.emitCall(irRuntimeFuncRef(NUMBER_REPRESENTATION_HELPER), [value], irVal({ kind: "f64" }))!
    : builder.emitDynToNumber(value);
}

/** A binary operator's operands: their values and the expressions they lower. */
export interface BinaryOperands {
  readonly lhs: IrValueId;
  readonly rhs: IrValueId;
  readonly left: ts.Expression;
  readonly right: ts.Expression;
}

/** The row of `table` under `key`, if it has one of its own. */
const own = <T extends object>(table: T, key: string): T[keyof T] | undefined =>
  Object.hasOwn(table, key) ? table[key as keyof T] : undefined;

/**
 * `l <op> r` of a dynamic operand pair where it takes the BigInt route ({@link takesBigIntRoute}, which refuses an
 * operator without one), through the operator's own helper: a ToNumeric operator's answer is a carrier, a relational
 * operator's a Boolean. `null` off the route, for `+` and equality (their general lowering is the carrier's already)
 * and for an operand with no carrier.
 */
export function lowerBigIntCarryingBinary(
  cx: BigIntRouteContext,
  op: ts.SyntaxKind,
  { lhs, rhs, left, right }: BinaryOperands,
  host: FunctionObjectLoweringHost,
): IrValueId | null {
  const token = ts.tokenToString(op)!;
  const relational = own(RELATIONAL_OPERATORS, token);
  const operator = relational ?? own(NUMERIC_OPERATORS, token);
  if (operator === undefined) return null;
  // (#8378) A numeric operator over a BigInt and a Number throws. Beside an operand that is no carrier, a BigInt the
  // checker cannot see therefore needs no route: the Number lowering's ToNumber throws the TypeError.
  const mayMeetBigInt =
    relational === undefined
      ? [lhs, rhs].every((v) => host.builder.typeOf(v).kind === "dynamic") && mayAnswerBigInt(cx, left, right)
      : mayBeBigInt(cx, left) || mayBeBigInt(cx, right);
  if (!takesBigIntRoute(cx, op, mayMeetBigInt, left, right)) return null;
  const [l, r] = [carrierOperand(lhs, left, host), carrierOperand(rhs, right, host)];
  if (l === null || r === null) return null;
  const type = relational === undefined ? irDynamic() : irBool();
  return host.builder.emitCall(irRuntimeFuncRef(operator.helper), [l, r], type);
}

const PREFIX_OPERATORS: Partial<Record<ts.SyntaxKind, "negate" | "complement">> = {
  [ts.SyntaxKind.MinusToken]: "negate",
  [ts.SyntaxKind.TildeToken]: "complement",
};
const UPDATE_OPERATORS: Partial<Record<ts.SyntaxKind, "increment" | "decrement">> = {
  [ts.SyntaxKind.PlusPlusToken]: "increment",
  [ts.SyntaxKind.MinusMinusToken]: "decrement",
};

const unaryNumeric = (
  operator: keyof typeof UNARY_NUMERIC_OPERATORS,
  value: IrValueId,
  host: FunctionObjectLoweringHost,
): IrValueId =>
  host.builder.emitCall(irRuntimeFuncRef(UNARY_NUMERIC_OPERATORS[operator].helper), [value], irDynamic())!;

/**
 * `-v` or `~v` of the dynamic `value` where it takes the BigInt route, a carrier; `null` off the route and for any
 * other prefix operator.
 */
export function lowerBigIntCarryingPrefix(
  cx: BigIntRouteContext,
  expr: ts.PrefixUnaryExpression,
  value: IrValueId,
  host: FunctionObjectLoweringHost,
): IrValueId | null {
  const operator = PREFIX_OPERATORS[expr.operator];
  if (operator === undefined || host.builder.typeOf(value).kind !== "dynamic") return null;
  if (!takesBigIntRoute(cx, expr.operator, mayBeBigInt(cx, expr.operand), expr.operand)) return null;
  return unaryNumeric(operator, value, host);
}

/**
 * `++` / `--` (`token`) of the carrier `current`, the value of `operand`, where it takes the BigInt route: ToNumeric
 * of it, if anything uses that, and the stepped value, both carriers. `null` off the route.
 */
export function lowerBigIntCarryingUpdate(
  cx: BigIntRouteContext,
  token: ts.SyntaxKind,
  operand: ts.Expression,
  current: IrValueId,
  host: FunctionObjectLoweringHost,
): { readonly old: IrValueId; readonly updated: IrValueId; readonly stored: IrValueId } | null {
  const step = UPDATE_OPERATORS[token];
  if (step === undefined || !takesBigIntRoute(cx, token, mayBeBigInt(cx, operand), operand)) return null;
  // The step converts by itself. Only `x++` whose value is used needs the converted value before it.
  const update = operand.parent;
  const old =
    ts.isPrefixUnaryExpression(update) || isDiscardedValue(update) ? current : unaryNumeric("numeric", current, host);
  const updated = unaryNumeric(step, old, host);
  return { old, updated, stored: updated };
}
