// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How far a loop condition lets a counter go: shared by the proof on the source and the one on the IR (#3760, #7683). */

import { numberComparisonOf, type NumberRelation } from "../../shared/contracts/number-comparisons.js";

export const I32_MIN = -2147483648;
export const I32_MAX = 2147483647;
/** The greatest bound a check lets through. No JS engine has a longer string, but an array may claim any `length`. */
export const MAX_CHECKED_BOUND = 2 ** 30;

/** How a loop condition relates the counter (on the left) to its bound. */
export type CounterRelation = Exclude<NumberRelation, "eq" | "ne">;

const MIRRORED: Record<CounterRelation, CounterRelation> = { lt: "gt", le: "ge", gt: "lt", ge: "le" };

const NEGATED: Record<CounterRelation, CounterRelation> = { lt: "ge", le: "gt", gt: "le", ge: "lt" };

/** The relation that the operator `op` asks for, of a counter that is read with its sign. */
export function counterRelationOf(op: string): CounterRelation | undefined {
  const comparison = numberComparisonOf(op);
  if (!comparison || comparison.operands === "uint32") return undefined;
  const { relation } = comparison;
  return relation === "eq" || relation === "ne" ? undefined : relation;
}

/** The relation as seen from the other operand: `a < b` is `b > a`. */
export function mirroredRelation(relation: CounterRelation): CounterRelation {
  return MIRRORED[relation];
}

/** The relation that holds where this one does not, and neither operand is NaN. */
export function negatedRelation(relation: CounterRelation): CounterRelation {
  return NEGATED[relation];
}

/**
 * The last integer `counter <relation> limit` lets through on the way `delta` moves the counter, or `undefined` when
 * the condition does not stop it on that way.
 */
export function lastCounterValue(relation: CounterRelation, limit: number, delta: number): number | undefined {
  if (delta > 0 && relation === "lt") return Math.ceil(limit) - 1;
  if (delta > 0 && relation === "le") return Math.floor(limit);
  if (delta < 0 && relation === "gt") return Math.floor(limit) + 1;
  if (delta < 0 && relation === "ge") return Math.ceil(limit);
  return undefined;
}

export function fitsInt32(value: number): boolean {
  return value >= I32_MIN && value <= I32_MAX;
}
