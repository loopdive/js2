// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The magnitude and the extremes of integers as a comparison and a `select` (#9320): what `integer-math.ts` makes of
 * `Math.abs`, `Math.min` and `Math.max`, and what the ranges and the zeros of the answer rest on.
 */
import { numberComparisonOf, type NumberRelation } from "../../shared/contracts/number-comparisons.js";
import type { IrInstr, IrInstrSelect, IrValueId } from "../core/nodes.js";

/** The relation of the first number to the second one where it is the extreme. */
const EXTREMES = { "math.min": "lt", "math.max": "gt" } as const satisfies Record<string, NumberRelation>;
type Extreme = keyof typeof EXTREMES;

export type NumberChoice =
  | { readonly kind: "magnitude"; readonly of: IrValueId }
  | { readonly kind: "extreme"; readonly id: Extreme };

export const extremeRelationOf = (id: string): "lt" | "gt" | undefined => EXTREMES[id as Extreme];

/** `a < b ? a : b` and `a > b ? a : b`, and `x > 0 ? x : 0 - x`. */
export function numberChoiceOf(
  { condition, whenTrue, whenFalse }: IrInstrSelect,
  defs: ReadonlyMap<IrValueId, IrInstr>,
): NumberChoice | undefined {
  const test = defs.get(condition);
  if (test?.kind !== "binary" || test.lhs !== whenTrue) return undefined;
  const comparison = numberComparisonOf(test.op);
  if (!comparison || comparison.operands === "uint32") return undefined;
  if (test.rhs === whenFalse) {
    const id = (Object.keys(EXTREMES) as Extreme[]).find((each) => EXTREMES[each] === comparison.relation);
    return id && { kind: "extreme", id };
  }
  const negated = defs.get(whenFalse);
  const isNegated = negated?.kind === "binary" && negated.op.endsWith(".sub") && negated.rhs === whenTrue;
  if (comparison.relation !== "gt" || !isNegated || !isZero(test.rhs, defs) || !isZero(negated.lhs, defs))
    return undefined;
  return { kind: "magnitude", of: whenTrue };
}

function isZero(value: IrValueId, defs: ReadonlyMap<IrValueId, IrInstr>): boolean {
  const def = defs.get(value);
  return def?.kind === "const" && "value" in def.value && Number(def.value.value) === 0;
}
