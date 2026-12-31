// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * How far a slot can get in a loop whose condition does not test it (#8892): a pass changes it by so much, and another
 * slot of the loop, which every pass moves on, limits the passes.
 *
 * What a pass does to a slot is the difference between the definition at its end and the merge at its start. It is
 * found by walking the definitions back, over steps by an integer, to that merge. The steps only add up to that
 * difference where f64 rounds none of the sums, so each answer is checked against the farthest one of them.
 */
import type { IrValueId } from "../core/nodes.js";
import { Kind, Op } from "../packed/codes.js";
import type { Definitions } from "../packed/definitions.js";
import {
  addRanges,
  multiplyRanges,
  safeRange,
  subtractRanges,
  unionRange,
  type IntegerRange,
} from "./integer-range.js";
import { unguarded, type IrLoop, type SlotDef, type SlotMerge, type SlotSsa, type SlotValue } from "./slot-ssa.js";

/** The ranges that are known so far. */
export interface KnownRanges {
  readonly defs: Definitions;
  /** The merges at the start of each loop. */
  readonly headers: ReadonlyMap<IrLoop, readonly SlotMerge[]>;
  readonly reaching: SlotSsa["reaching"];
  readonly rangeOf: (value: IrValueId) => IntegerRange | undefined;
  readonly rangeOfDef: (def: SlotDef) => IntegerRange | undefined;
  /** The values that an `if` can answer, by its own value. */
  readonly answersOf: (branch: IrValueId) => readonly IrValueId[];
}

interface Movement {
  /** How much more the slot holds in the end. */
  readonly by: IntegerRange;
  /** How far the sums on the way are from what the slot held before the first one. */
  readonly reach: IntegerRange;
}

const NONE: IntegerRange = { min: 0, max: 0 };
const NO_MOVEMENT: Movement = { by: NONE, reach: NONE };

/**
 * The walks give up at a value that is farther from where the first one starts, for the rest of the round. It would use
 * up the stack.
 */
const MAX_DEPTH = 300;

/** No loop runs more passes (#9163): at one per nanosecond, they take three days. */
const MAX_PASSES = 2 ** 48;

/** Asked while ranges get narrower. What it found with the ranges of that time stays true. */
export class LoopGrowth {
  private readonly inPass = new Map<SlotMerge, Movement | undefined>();
  private readonly passes = new Map<IrLoop, IntegerRange>();
  private depth = 0;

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

  /** What one step of a walk finds. */
  deeper(find: () => Movement | undefined): Movement | undefined {
    if (this.depth === MAX_DEPTH) return undefined;
    this.depth++;
    const found = find();
    this.depth--;
    return found;
  }

  private movementInPass(header: SlotMerge): Movement | undefined {
    return remembered(this.inPass, header, () => new Walk(header, this.known, this).toDef(header.inputs[1]));
  }

  /** A slot that every pass moves on by at least `step` starts no more passes than its range has room for. */
  private passesOf(loop: IrLoop): IntegerRange {
    const limits = this.known.headers.get(loop)!.flatMap((header) => {
      const range = this.known.rangeOfDef(header);
      const pass = range && this.movementInPass(header);
      if (!pass || !isExact(range, pass)) return [];
      const step = Math.max(pass.by.min, -pass.by.max);
      return step > 0 ? Math.floor((range.max - range.min) / step) : [];
    });
    return { min: 0, max: Math.min(MAX_PASSES, ...limits) };
  }
}

/** Every sum on the way of a slot that starts in `range` is a safe integer. */
const isExact = (range: IntegerRange, { reach }: Movement): boolean => safeRange(addRanges(range, reach)) !== undefined;

function remembered<K, V>(answers: Map<K, V>, key: K, find: () => V): V {
  if (!answers.has(key)) answers.set(key, find());
  return answers.get(key)!;
}

/** The way of a slot from `start`, through one pass. */
class Walk {
  private readonly movements = new Map<SlotDef | IrValueId, Movement | undefined>();

  constructor(
    private readonly start: SlotMerge,
    private readonly known: KnownRanges,
    private readonly growth: LoopGrowth,
  ) {}

  toDef(def: SlotDef | undefined): Movement | undefined {
    const value = def && unguarded(def);
    if (value === undefined) return undefined;
    return value === this.start ? NO_MOVEMENT : this.once(value, () => this.toOtherDef(value));
  }

  private toOtherDef(def: SlotValue): Movement | undefined {
    if (def.kind === "write") return this.toValue(def.write.value);
    if (def.kind !== "merge") return undefined;
    if (!def.loop) return def.inputs.map((input) => this.toDef(input)).reduce(either);
    const before = this.toDef(def.inputs[0]);
    return before && then(before, this.growth.movementOf(def));
  }

  private toValue(value: IrValueId): Movement | undefined {
    switch (this.known.defs.kindOf(value)) {
      case Kind["slot.read"]:
        return this.toDef(this.known.reaching.get(value));
      case Kind.binary:
        return this.once(value, () => this.toResult(value));
      case Kind.if:
        return this.once(value, () => this.known.answersOf(value).map(this.toValue, this).reduce(either));
      default:
        return undefined;
    }
  }

  /** An i32 sum that may wrap has no range, and neither has a slot that it flows to. Nobody asks how that one moves. */
  private toResult(value: IrValueId): Movement | undefined {
    const { rangeOf, defs } = this.known;
    const operator = defs.operationOf(value);
    const isSum = operator === Op["f64.add"] || operator === Op["i32.add"];
    if (!isSum && operator !== Op["f64.sub"] && operator !== Op["i32.sub"]) return undefined;
    const [lhs, rhs] = [defs.operandOf(value, 0), defs.operandOf(value, 1)];
    const left = this.toValue(lhs);
    if (left) return then(left, stepBy(isSum ? rangeOf(rhs) : negated(rangeOf(rhs))));
    const right = isSum ? this.toValue(rhs) : undefined;
    return right && then(right, stepBy(rangeOf(lhs)));
  }

  private once(place: SlotDef | IrValueId, find: () => Movement | undefined): Movement | undefined {
    return this.growth.deeper(() => remembered(this.movements, place, find));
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
