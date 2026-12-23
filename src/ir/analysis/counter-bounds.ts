// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How far a loop condition lets a counter go: shared by the proof on the source and the one on the IR (#3760, #7683). */

export const I32_MIN = -2147483648;
export const I32_MAX = 2147483647;

/** How a loop condition relates the counter (on the left) to its bound. */
export type CounterRelation = "lt" | "le" | "gt" | "ge";

const MIRRORED: Record<CounterRelation, CounterRelation> = { lt: "gt", le: "ge", gt: "lt", ge: "le" };

/** The relation as seen from the other operand: `a < b` is `b > a`. */
export function mirroredRelation(relation: CounterRelation): CounterRelation {
  return MIRRORED[relation];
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
