// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The magnitude and the extremes of integers as a comparison and a `select` (#9320): what `integer-math.ts` makes of
 * `Math.abs`, `Math.min` and `Math.max`, and what the ranges and the zeros of the answer rest on.
 */
import type { NumberRelation } from "../../shared/contracts/number-comparisons.js";
import type { IrValueId } from "../core/nodes.js";
import { comparisonOf, Op } from "../packed/codes.js";
import type { Definitions } from "../packed/definitions.js";

/** The relation of the first number to the second one where it is the extreme. */
const EXTREMES = { "math.min": "lt", "math.max": "gt" } as const satisfies Record<string, NumberRelation>;
type Extreme = keyof typeof EXTREMES;

export type NumberChoice =
  | { readonly kind: "magnitude"; readonly of: IrValueId }
  | { readonly kind: "extreme"; readonly id: Extreme };

export const extremeRelationOf = (id: string): "lt" | "gt" | undefined => EXTREMES[id as Extreme];

/** What `select` is: `a < b ? a : b` or `a > b ? a : b`, or `x > 0 ? x : 0 - x`. */
export function numberChoiceOf(select: IrValueId, defs: Definitions): NumberChoice | undefined {
  const [test, whenTrue, whenFalse] = [0, 1, 2].map((index) => defs.operandOf(select, index)) as [
    IrValueId,
    IrValueId,
    IrValueId,
  ];
  const comparison = comparisonOf(defs.operationOf(test));
  if (!comparison || comparison.operands === "uint32" || defs.operandOf(test, 0) !== whenTrue) return undefined;
  const { relation } = comparison;
  const bound = defs.operandOf(test, 1);
  if (bound === whenFalse) {
    if (relation === EXTREMES["math.min"]) return { kind: "extreme", id: "math.min" };
    return relation === EXTREMES["math.max"] ? { kind: "extreme", id: "math.max" } : undefined;
  }
  const isNegated = DIFFERENCES.has(defs.operationOf(whenFalse)) && defs.operandOf(whenFalse, 1) === whenTrue;
  if (relation !== "gt" || !isNegated || !isZero(bound, defs) || !isZero(defs.operandOf(whenFalse, 0), defs))
    return undefined;
  return { kind: "magnitude", of: whenTrue };
}

const DIFFERENCES: ReadonlySet<number> = new Set([Op["f64.sub"], Op["i32.sub"], Op["i64.sub"]]);

const isZero = (value: IrValueId, defs: Definitions): boolean => defs.constantOf(value) === 0;
