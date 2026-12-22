// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8349) The front end's operators over an operand the checker types with a BigInt member, on the Prepared lane:
 * the operator's helper over both operands on the carrier, which the dynamic-value legalization expands with a BigInt
 * arm (`program/dynamic-numeric-operators.ts`, `program/dynamic-comparisons.ts`). The typed lowering of these
 * operators reads ToNumber, which a BigInt has none of; `+` and equality already take the carrier there. Any other
 * operator, and any other lane, keeps the refusal (`bigint-operand-refusal.ts`).
 */
import { ts } from "../../ts-api.js";
import { irBool } from "../numeric/boolean-brand.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import {
  carrierOperand,
  onPreparedDynamicLane,
  type FunctionObjectLoweringHost,
  type LaneResolver,
} from "../functions/function-object-lowering.js";
import { isBigIntCarryingOperator, isBigIntUnsafeDynamicOperator } from "../analysis/operand-admissibility.js";
import {
  IR_DYN_NEGATE_FN,
  NUMERIC_OPERATORS,
  RELATIONAL_OPERATORS,
} from "../../shared/contracts/dynamic-operator-helpers.js";
import {
  refuseBigIntDynamicOperand,
  someBigIntOperand,
  type BigIntOperandPredicate,
} from "./bigint-operand-refusal.js";

interface BigIntRouteContext {
  readonly resolver?: NonNullable<LaneResolver> & { isBigIntOperand?: BigIntOperandPredicate };
  readonly unselected?: boolean;
  readonly funcName: string;
}

/**
 * Whether the dynamic `operator` over these operands takes the BigInt route: an operand has a BigInt member, and the
 * Prepared lane's legalization implements the operator over it. A BigInt operand without that route is refused.
 */
export function takesBigIntRoute(
  cx: BigIntRouteContext,
  operator: ts.SyntaxKind,
  ...operands: readonly ts.Expression[]
): boolean {
  if (!someBigIntOperand(cx.resolver?.isBigIntOperand, ...operands)) return false;
  if (!onPreparedDynamicLane(cx.resolver) || !isBigIntCarryingOperator(operator))
    refuseBigIntDynamicOperand(cx, ...operands);
  return true;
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
  expr: ts.BinaryExpression,
  lhs: IrValueId,
  rhs: IrValueId,
  host: FunctionObjectLoweringHost,
): IrValueId | null {
  const op = expr.operatorToken.kind;
  if (!isBigIntUnsafeDynamicOperator(op) || !takesBigIntRoute(cx, op, expr.left, expr.right)) return null;
  const token = ts.tokenToString(op)!;
  const relational = own(RELATIONAL_OPERATORS, token);
  const operator = relational ?? own(NUMERIC_OPERATORS, token);
  if (operator === undefined) return null;
  const [left, right] = [carrierOperand(lhs, expr.left, host), carrierOperand(rhs, expr.right, host)];
  if (left === null || right === null) return null;
  const type = relational === undefined ? irDynamic() : irBool();
  return host.builder.emitCall(irRuntimeFuncRef(operator.helper), [left, right], type);
}

/** `-v` of the carrier `value` on the BigInt route, a carrier. */
export function lowerBigIntCarryingNegate(value: IrValueId, host: FunctionObjectLoweringHost): IrValueId {
  return host.builder.emitCall(irRuntimeFuncRef(IR_DYN_NEGATE_FN), [value], irDynamic())!;
}
