// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How far a loop condition lets a counter go: shared by the proof on the source and the one on the IR (#3760, #7683). */

import {
  numberComparisonOf,
  type NumberRelation,
  type OrderRelation,
} from "../../shared/contracts/number-comparisons.js";

export const I32_MIN = -2147483648;
export const I32_MAX = 2147483647;

/** The greatest bound a check lets through. No JS engine has a longer string, but an array may claim any `length`. */
export const MAX_CHECKED_BOUND = 2 ** 30;

const MIRRORED: Record<NumberRelation, NumberRelation> = { lt: "gt", le: "ge", gt: "lt", ge: "le", eq: "eq", ne: "ne" };

const NEGATED: Record<NumberRelation, NumberRelation> = { lt: "ge", le: "gt", gt: "le", ge: "lt", eq: "ne", ne: "eq" };

export interface NumberOrder {
  readonly relation: OrderRelation;
  readonly operands: "f64" | "int64" | "int32";
}

/** The order that the operator `op` asks of two numbers that are read with their sign. */
export function orderOf(op: string): NumberOrder | undefined {
  const comparison = numberComparisonOf(op);
  if (!comparison || comparison.operands === "uint32") return undefined;
  const { relation, operands } = comparison;
  return relation === "eq" || relation === "ne" ? undefined : { relation, operands };
}

/** The relation as seen from the other operand: `a < b` is `b > a`. */
export function mirroredRelation(relation: OrderRelation): OrderRelation;
export function mirroredRelation(relation: NumberRelation): NumberRelation;
export function mirroredRelation(relation: NumberRelation): NumberRelation {
  return MIRRORED[relation];
}

/** The relation that holds where this one does not, and neither operand is NaN. */
export function negatedRelation(relation: NumberRelation): NumberRelation {
  return NEGATED[relation];
}

/**
 * The last integer `counter <relation> limit` lets through on the way `delta` moves the counter, or `undefined` when
 * the condition does not stop it on that way.
 */
export function lastCounterValue(relation: NumberRelation, limit: number, delta: number): number | undefined {
  if (delta > 0 && relation === "lt") return Math.ceil(limit) - 1;
  if (delta > 0 && (relation === "le" || relation === "eq")) return Math.floor(limit);
  if (delta < 0 && relation === "gt") return Math.floor(limit) + 1;
  if (delta < 0 && (relation === "ge" || relation === "eq")) return Math.ceil(limit);
  return undefined;
}

export function fitsInt32(value: number): boolean {
  return value >= I32_MIN && value <= I32_MAX;
}
