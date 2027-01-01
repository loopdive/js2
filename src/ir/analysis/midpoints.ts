// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10912) The middle of a range, `low + ((high - low) >> 1)`, as a binary search computes it behind `low <= high`. */
import type { IrValueId } from "../core/nodes.js";
import { Op } from "../packed/codes.js";
import type { Definitions } from "../packed/definitions.js";
import { I32_MAX } from "./counter-bounds.js";
import type { IntegerRange } from "./integer-range.js";
import { unguarded, type SlotDef, type SlotSsa } from "./slot-ssa.js";

export interface Midpoint {
  readonly low: IrValueId;
  readonly high: IrValueId;
}

/** The ends that the sum `value` is between. */
export function midpointOf(value: IrValueId, defs: Definitions, reaching: SlotSsa["reaching"]): Midpoint | undefined {
  if (defs.operationOf(value) !== Op["f64.add"]) return undefined;
  const [low, half] = [defs.operandOf(value, 0), defs.operandOf(value, 1)];
  const distance = defs.operandUnder(Op["js.shr_s"], half);
  if (distance === undefined || defs.operationOf(distance) !== Op["f64.sub"]) return undefined;
  const high = defs.operandOf(distance, 0);
  /** What a slot has at its read. All slots share what stands for an entry or for an unknown value. */
  const definitionOf = (read: IrValueId): SlotDef | undefined => {
    const def = reaching.get(read);
    const source = def && unguarded(def);
    return source?.kind === "write" || source?.kind === "merge" ? source : undefined;
  };
  const isSame = (a: IrValueId, b: IrValueId): boolean => {
    const [first, second] = [definitionOf(a), definitionOf(b)];
    return a === b || (first !== undefined && first === second);
  };
  /** Whether a test in front of `from` tells that it is not past `to`. */
  const isOrdered = (from: IrValueId, to: IrValueId, relations: ReadonlySet<string>): boolean => {
    for (let def: SlotDef | undefined = reaching.get(from); def?.kind === "guarded"; def = def.def)
      if (relations.has(def.test.relation) && def.test.power === 1 && isSame(def.test.bound, to)) return true;
    return false;
  };
  if (!isSame(defs.operandOf(distance, 1), low)) return undefined;
  return isOrdered(high, low, NOT_BELOW) || isOrdered(low, high, NOT_ABOVE) ? { low, high } : undefined;
}

const NOT_BELOW: ReadonlySet<string> = new Set(["ge", "gt"]);
const NOT_ABOVE: ReadonlySet<string> = new Set(["le", "lt"]);

/** What is between the two ends. A distance past int32 would change its sign in the shift. */
export const rangeBetweenEnds = (low: IntegerRange, high: IntegerRange): IntegerRange | undefined =>
  high.max - low.min <= I32_MAX && low.min <= high.max ? { min: low.min, max: high.max } : undefined;
