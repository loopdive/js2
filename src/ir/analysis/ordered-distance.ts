// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10912) The distance of two numbers in a place that a test of their order leads to, like `high - low` behind `low <= high`.
 * It is not negative, and `low` with a part of it, as in the middle of a binary search, is between the two. The ranges of
 * both numbers alone tell neither.
 */
import type { IrValueId } from "../core/nodes.js";
import { Held, Op } from "../packed/codes.js";
import type { Definitions } from "../packed/definitions.js";
import { I32_MAX } from "./counter-bounds.js";
import { divisionOf } from "./integer-divisions.js";
import type { IntegerRange } from "./integer-range.js";
import { unguarded, type SlotDef, type SlotSsa } from "./slot-ssa.js";

export class OrderedDistances {
  constructor(
    private readonly defs: Definitions,
    private readonly reaching: SlotSsa["reaching"],
  ) {}

  /** Whether `value` is the distance from a number to one that is not below it. */
  has(value: IrValueId): boolean {
    const { defs } = this;
    if (defs.operationOf(value) !== Op["f64.sub"]) return false;
    const [high, low] = [defs.operandOf(value, 0), defs.operandOf(value, 1)];
    return this.isOrdered(high, low, NOT_BELOW) || this.isOrdered(low, high, NOT_ABOVE);
  }

  /** The ends that the sum `value` is between. */
  endsAround(value: IrValueId): readonly [low: IrValueId, high: IrValueId] | undefined {
    const { defs } = this;
    if (defs.operationOf(value) !== Op["f64.add"]) return undefined;
    const low = defs.operandOf(value, 0);
    const distance = partlyIn(defs.operandOf(value, 1), defs);
    if (distance === undefined || !this.has(distance) || !this.isSame(defs.operandOf(distance, 1), low))
      return undefined;
    return [low, defs.operandOf(distance, 0)];
  }

  /** Whether a test in front of `from` tells how it compares to `to`. */
  private isOrdered(from: IrValueId, to: IrValueId, relations: ReadonlySet<string>): boolean {
    for (let def: SlotDef | undefined = this.reaching.get(from); def?.kind === "guarded"; def = def.def)
      if (relations.has(def.test.relation) && def.test.power === 1 && this.isSame(def.test.bound, to)) return true;
    return false;
  }

  private isSame(a: IrValueId, b: IrValueId): boolean {
    const [first, second] = [this.definitionOf(a), this.definitionOf(b)];
    return a === b || (first !== undefined && first === second);
  }

  /** What a slot has at its read. All slots share what stands for an entry or for an unknown value. */
  private definitionOf(read: IrValueId): SlotDef | undefined {
    const def = this.reaching.get(read);
    const source = def && unguarded(def);
    return source?.kind === "write" || source?.kind === "merge" ? source : undefined;
  }
}

/** The number of which `part` is at most the whole, as long as it is an int32 that is not negative. */
function partlyIn(part: IrValueId, defs: Definitions): IrValueId | undefined {
  const shifted = defs.operandUnder(Op["js.shr_s"], part) ?? defs.operandUnder(Op["js.shr_u"], part);
  if (shifted !== undefined) return shifted;
  const [dividend, divisor] = divisionOf(part, defs) ?? [];
  const isPart = divisor !== undefined && defs.constantIn(divisor) !== Held.none && defs.constantOf(divisor) >= 1;
  return isPart ? dividend : undefined;
}

const NOT_BELOW: ReadonlySet<string> = new Set(["ge", "gt"]);
const NOT_ABOVE: ReadonlySet<string> = new Set(["le", "lt"]);

/** What is between the two ends. A distance past int32 would change its sign in the shift. */
export const rangeBetweenEnds = (low: IntegerRange, high: IntegerRange): IntegerRange | undefined =>
  high.max - low.min <= I32_MAX && low.min <= high.max ? { min: low.min, max: high.max } : undefined;
