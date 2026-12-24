// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * How far a slot can get in a loop whose condition does not test it (#8892): a pass changes it by so much, and another
 * slot of the loop, which every pass moves on, limits the passes.
 *
 * What a pass does to a slot is the difference between the definition at its end and the merge at its start. It is
 * found by walking the definitions back, over steps by an integer, to that merge. The steps only add up to that
 * difference where f64 rounds none of the sums, so each answer is checked against the farthest one of them.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import {
  addRanges,
  multiplyRanges,
  safeRange,
  subtractRanges,
  unionRange,
  type IntegerRange,
} from "./integer-range.js";
import type { IrLoop, SlotDef, SlotMerge, SlotSsa } from "./slot-ssa.js";

/** The ranges that are known so far. */
export interface KnownRanges {
  readonly defs: ReadonlyMap<IrValueId, IrInstr>;
  readonly ssa: SlotSsa;
  readonly rangeOf: (value: IrValueId) => IntegerRange | undefined;
  readonly rangeOfDef: (def: SlotDef) => IntegerRange | undefined;
  /** The merges at the start of a loop. */
  readonly headersOf: (loop: IrLoop) => readonly SlotMerge[];
}

interface Movement {
  /** How much more the slot holds in the end. */
  readonly by: IntegerRange;
  /** How far the sums on the way are from what the slot held before the first one. */
  readonly reach: IntegerRange;
}

const NONE: IntegerRange = { min: 0, max: 0 };
const NO_MOVEMENT: Movement = { by: NONE, reach: NONE };

/** Asked while ranges get narrower. What it found with the ranges of that time stays true. */
export class LoopGrowth {
  private readonly inPass = new Map<SlotMerge, Movement | undefined>();
  private readonly passes = new Map<IrLoop, IntegerRange | undefined>();

  constructor(private readonly known: KnownRanges) {}

  /** What `header` can hold at the start of a pass, by what it held before the loop and how far the passes move it. */
  rangeOf(header: SlotMerge): IntegerRange | undefined {
    const before = this.known.rangeOfDef(header.inputs[0]!);
    const moved = this.movementOf(header);
    return before && moved && isExact(before, moved) ? addRanges(before, moved.by) : undefined;
  }

  /** What all the passes of its loop do to `header`. */
  movementOf(header: SlotMerge): Movement | undefined {
    const pass = this.movementInPass(header);
    const passes = pass && remembered(this.passes, header.loop!, () => this.passesOf(header.loop!));
    const by = passes && multiplyRanges(pass.by, passes);
    const reach = by && addRanges(by, pass.reach);
    return reach && { by, reach };
  }

  private movementInPass(header: SlotMerge): Movement | undefined {
    return remembered(this.inPass, header, () => new Walk(header, this.known, this).toDef(header.inputs[1]));
  }

  /** A slot that every pass moves on by at least `step` starts no more passes than its range has room for. */
  private passesOf(loop: IrLoop): IntegerRange | undefined {
    const limits = this.known.headersOf(loop).flatMap((header) => {
      const range = this.known.rangeOfDef(header);
      const pass = range && this.movementInPass(header);
      if (!pass || !isExact(range, pass)) return [];
      const step = Math.max(pass.by.min, -pass.by.max);
      return step > 0 ? Math.floor((range.max - range.min) / step) : [];
    });
    return limits.length > 0 ? { min: 0, max: Math.min(...limits) } : undefined;
  }
}

/** Every sum on the way of a slot that starts in `range` is a safe integer. */
const isExact = (range: IntegerRange, { reach }: Movement): boolean => safeRange(addRanges(range, reach)) !== undefined;

function remembered<K, V>(answers: Map<K, V>, key: K, find: () => V): V {
  if (!answers.has(key)) answers.set(key, find());
  return answers.get(key)!;
}

/** The walk gives up at a definition that is farther from the start of the pass. It would use up the stack. */
const MAX_DEPTH = 100;

/** The way of a slot from `start`, through one pass. */
class Walk {
  private readonly movements = new Map<SlotDef, Movement | undefined>();
  private depth = 0;

  constructor(
    private readonly start: SlotMerge,
    private readonly known: KnownRanges,
    private readonly growth: LoopGrowth,
  ) {}

  toDef(def: SlotDef | undefined): Movement | undefined {
    if (def === this.start) return NO_MOVEMENT;
    if (def === undefined || this.depth === MAX_DEPTH) return undefined;
    if (!this.movements.has(def)) {
      this.depth++;
      this.movements.set(def, this.toOtherDef(def));
      this.depth--;
    }
    return this.movements.get(def);
  }

  private toOtherDef(def: SlotDef): Movement | undefined {
    switch (def.kind) {
      case "guarded":
        return this.toDef(def.def);
      case "write":
        return this.toValue(def.write.value);
      case "merge": {
        if (def.loop) {
          const before = this.toDef(def.inputs[0]);
          return before && then(before, this.growth.movementOf(def));
        }
        return def.inputs.map((input) => this.toDef(input)).reduce(either);
      }
      default:
        return undefined;
    }
  }

  private toValue(value: IrValueId): Movement | undefined {
    const { defs, ssa, rangeOf } = this.known;
    const def = defs.get(value);
    if (def?.kind === "slot.read") return this.toDef(ssa.reaching.get(value));
    if (def?.kind === "unary" && def.op === "f64.convert_i32_s") return this.toValue(def.rand);
    if (def?.kind !== "binary") return undefined;
    // An i32 sum without a range may wrap.
    const isSum = def.op === "f64.add" || (def.op === "i32.add" && rangeOf(value));
    const isDifference = def.op === "f64.sub" || (def.op === "i32.sub" && rangeOf(value));
    if (!isSum && !isDifference) return undefined;
    const left = this.toValue(def.lhs);
    if (left) return then(left, stepBy(isSum ? rangeOf(def.rhs) : negated(rangeOf(def.rhs))));
    const right = isSum ? this.toValue(def.rhs) : undefined;
    return right && then(right, stepBy(rangeOf(def.lhs)));
  }
}

const negated = (range: IntegerRange | undefined): IntegerRange | undefined => range && subtractRanges(NONE, range);

const stepBy = (by: IntegerRange | undefined): Movement | undefined => by && { by, reach: by };

function then(first: Movement, next: Movement | undefined): Movement | undefined {
  const by = next && addRanges(first.by, next.by);
  const reach = next && addRanges(first.by, next.reach);
  return by && reach && { by, reach: unionRange(first.reach, reach) };
}

const either = (one: Movement | undefined, other: Movement | undefined): Movement | undefined =>
  one && other && { by: unionRange(one.by, other.by), reach: unionRange(one.reach, other.reach) };
