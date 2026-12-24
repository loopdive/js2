// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How far a loop condition lets a counter go: shared by the proof on the source and the one on the IR (#3760, #7683). */

import { numberComparisonOf, type OrderRelation } from "../../shared/contracts/number-comparisons.js";

export const I32_MIN = -2147483648;
export const I32_MAX = 2147483647;

const MIRRORED: Record<OrderRelation, OrderRelation> = { lt: "gt", le: "ge", gt: "lt", ge: "le" };

const NEGATED: Record<OrderRelation, OrderRelation> = { lt: "ge", le: "gt", gt: "le", ge: "lt" };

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
export function mirroredRelation(relation: OrderRelation): OrderRelation {
  return MIRRORED[relation];
}

/** The relation that holds where this one does not, and neither operand is NaN. */
export function negatedRelation(relation: OrderRelation): OrderRelation {
  return NEGATED[relation];
}

/**
 * The last integer `counter <relation> limit` lets through on the way `delta` moves the counter, or `undefined` when
 * the condition does not stop it on that way.
 */
export function lastCounterValue(relation: OrderRelation, limit: number, delta: number): number | undefined {
  if (delta > 0 && relation === "lt") return Math.ceil(limit) - 1;
  if (delta > 0 && relation === "le") return Math.floor(limit);
  if (delta < 0 && relation === "gt") return Math.floor(limit) + 1;
  if (delta < 0 && relation === "ge") return Math.ceil(limit);
  return undefined;
}

export function fitsInt32(value: number): boolean {
  return value >= I32_MIN && value <= I32_MAX;
}
