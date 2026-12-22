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
import { isBigIntCarryingOperator } from "../analysis/operand-admissibility.js";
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
  if (operator === undefined || !takesBigIntRoute(cx, op, left, right)) return null;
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
  if (!takesBigIntRoute(cx, expr.operator, expr.operand)) return null;
  return unaryNumeric(operator, value, host);
}

/**
 * `++` / `--` (`token`) of the carrier `current`, the value of `operand`, where it takes the BigInt route: ToNumeric
 * of it and the stepped value, both carriers. `null` off the route.
 */
export function lowerBigIntCarryingUpdate(
  cx: BigIntRouteContext,
  token: ts.SyntaxKind,
  operand: ts.Expression,
  current: IrValueId,
  host: FunctionObjectLoweringHost,
): { readonly old: IrValueId; readonly updated: IrValueId; readonly stored: IrValueId } | null {
  const step = UPDATE_OPERATORS[token];
  if (step === undefined || !takesBigIntRoute(cx, token, operand)) return null;
  const old = unaryNumeric("numeric", current, host);
  const updated = unaryNumeric(step, old, host);
  return { old, updated, stored: updated };
}
