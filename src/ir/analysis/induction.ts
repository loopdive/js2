// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Which integers a value can be (#8667), and which `f64` slots are loop
// counters that always hold an int32 (#7683).
//
// The range of a value follows from its definition. A read of a slot sees
// everything that flows to it in the SSA view:
//
//   - a step stores `read + by` or `read - by`, where the loop's condition
//     let that same read through in the same iteration. On the way it moves
//     it ends at the last value the condition lets through, plus one step.
//     On the other way it only leaves the value it started from;
//   - any other write contributes the range of the value it stores.
//
// By induction over the writes, a read finds a value between the least and
// the greatest of these. `by`, the bound and the start may come from another
// counter. One that depends on the counter itself has no range, because the
// question is still open when it is asked again.
//
// "The same read" is what the SSA view provides: the step's operand and the
// condition's operand both have the loop's header merge as reaching
// definition, so no write lies between the header and either of them.
//
// A slot is a counter when it has a step and every write stores an int32. A
// bound that is not provable (`i <= n` with `n` a parameter) is left to
// guarded speculation.

import {
  forEachInstrDeep,
  type IrFunction,
  type IrInstr,
  type IrInstrBinary,
  type IrInstrSlotWrite,
  type IrValueId,
} from "../core/nodes.js";
import {
  fitsInt32,
  I32_MAX,
  I32_MIN,
  lastCounterValue,
  mirroredRelation,
  type CounterRelation,
} from "./counter-bounds.js";
import { stateSlotsOf } from "./effects.js";
import { addRanges, multiplyRanges, subtractRanges, type IntegerRange } from "./integer-range.js";
import type { IrLoop, SlotDef, SlotSsa } from "./slot-ssa.js";

export type IrDefinitions = ReadonlyMap<IrValueId, IrInstr>;

/** The instruction defining each value of a single-block function, nested buffers included. */
export function definitionsOf(fn: IrFunction): IrDefinitions {
  const defs = new Map<IrValueId, IrInstr>();
  for (const instr of fn.blocks[0]!.instrs) {
    forEachInstrDeep(instr, (nested) => {
      if (nested.result !== null) defs.set(nested.result, nested);
    });
  }
  return defs;
}

/**
 * The slots of `fn` that are proven counters. A slot that is only ever assigned constants is not listed: storing it as
 * `i32` gains nothing.
 */
export function countersOf(fn: IrFunction, ranges: IntegerRanges): ReadonlySet<number> {
  const writes = new Map<number, IrInstrSlotWrite[]>();
  const stateSlots = new Set<number>((fn.slots ?? []).flatMap((slot) => slot.stringBuilder?.presize?.boundSlot ?? []));
  for (const instr of fn.blocks[0]!.instrs) {
    forEachInstrDeep(instr, (nested) => {
      for (const slot of stateSlotsOf(nested)) stateSlots.add(slot);
      if (nested.kind !== "slot.write") return;
      const list = writes.get(nested.slotIndex);
      if (list) list.push(nested);
      else writes.set(nested.slotIndex, [nested]);
    });
  }

  const counters = new Set<number>();
  for (const [slot, slotWrites] of writes) {
    if (fn.slots![slot]!.type.kind !== "f64" || stateSlots.has(slot)) continue;
    const isStepped = slotWrites.some((write) => ranges.stepOf(write) !== undefined);
    if (isStepped && slotWrites.every((write) => int32Range(ranges.rangeOf(write.value)))) counters.add(slot);
  }
  return counters;
}

/** The integer an `f64` constant holds, when it is one int32 can represent. */
export function int32Constant(def: IrInstr | undefined): number | undefined {
  if (def?.kind !== "const" || def.value.kind !== "f64") return undefined;
  const value = def.value.value;
  return Number.isInteger(value) && fitsInt32(value) && !Object.is(value, -0) ? value : undefined;
}

/** `range` when every integer in it is an int32. */
export function int32Range(range: IntegerRange | undefined): IntegerRange | undefined {
  return range && fitsInt32(range.min) && fitsInt32(range.max) ? range : undefined;
}

/** A write that moves the value the loop's condition has let through. */
interface CounterStep {
  readonly read: IrValueId;
  /** What the step adds to it. All of it is positive, or all of it is negative. */
  readonly by: IntegerRange;
}

/** How many definitions a proof looks through: a chain of a thousand assignments would use up the stack. */
const MAX_DEPTH = 100;

/** The ranges of the values of one function. `defs` and `ssa` are those of the function. */
export class IntegerRanges {
  private readonly values = new Map<IrValueId, IntegerRange | undefined>();
  private readonly arriving = new Map<SlotDef, IntegerRange | undefined>();
  private readonly guarded = new Map<IrLoop, ReadonlySet<IrValueId>>();
  private depth = 0;

  constructor(
    private readonly defs: IrDefinitions,
    private readonly ssa: SlotSsa,
  ) {}

  /** The integers `value` can be, or `undefined` when it may be anything else: a fraction, NaN or `-0`. */
  rangeOf(value: IrValueId): IntegerRange | undefined {
    if (!this.values.has(value) && this.depth < MAX_DEPTH) {
      this.depth++;
      this.values.set(value, this.rangeOfDefinition(value));
      this.depth--;
    }
    return this.values.get(value);
  }

  /** The step `write` is, unless it stores something else. */
  stepOf({ slotIndex, value }: IrInstrSlotWrite): CounterStep | undefined {
    const sum = this.defs.get(value);
    if (sum?.kind !== "binary") return undefined;
    const { lhs: read, rhs } = sum;
    const operand = this.defs.get(read);
    if (operand?.kind !== "slot.read" || operand.slotIndex !== slotIndex) return undefined;
    if (!this.conditionBefore(read)) return undefined;
    const distance = this.rangeOf(rhs);
    // What a sum or a difference adds to its left operand is what it makes of 0. A product makes 0, which is no step.
    const by = distance && ARITHMETIC.get(sum.op)?.(ZERO, distance);
    return by && (by.min > 0 || by.max < 0) ? { read, by } : undefined;
  }

  private rangeOfDefinition(value: IrValueId): IntegerRange | undefined {
    const def = this.defs.get(value);
    switch (def?.kind) {
      case "const": {
        const constant = def.value.kind === "i32" ? def.value.value : int32Constant(def);
        return constant === undefined ? undefined : { min: constant, max: constant };
      }
      case "vec.len":
      case "string.len":
        return { min: 0, max: I32_MAX };
      case "unary":
        return def.op === "f64.convert_i32_s" ? (this.rangeOf(def.rand) ?? INT32) : undefined;
      case "binary": {
        const arithmetic = ARITHMETIC.get(def.op);
        if (!arithmetic) return undefined;
        const lhs = this.rangeOf(def.lhs);
        const rhs = lhs && this.rangeOf(def.rhs);
        return lhs && rhs && arithmetic(lhs, rhs);
      }
      case "slot.read":
        return this.rangeOfRead(value);
      default:
        return undefined;
    }
  }

  private rangeOfRead(read: IrValueId): IntegerRange | undefined {
    const def = this.ssa.reaching.get(read)!;
    if (!this.arriving.has(def)) {
      this.arriving.set(def, undefined);
      this.arriving.set(def, this.rangeArrivingFrom(def));
    }
    const range = this.arriving.get(def);
    // Where the condition cannot have held, `min` ends up above `max`. No value contradicts that: the read never runs.
    return (
      range && {
        min: Math.max(range.min, this.lastLetThrough(read, -1) ?? I32_MIN),
        max: Math.min(range.max, this.lastLetThrough(read, 1) ?? I32_MAX),
      }
    );
  }

  /** The least and the greatest value of everything that flows to `target`. */
  private rangeArrivingFrom(target: SlotDef): IntegerRange | undefined {
    let min = Infinity;
    let max = -Infinity;
    // The set grows while it is walked. A recursion would use up the stack in a long function.
    const flowing = new Set<SlotDef>([target]);
    for (const def of flowing) {
      if (def.kind === "merge") {
        for (const input of def.inputs) flowing.add(input);
        continue;
      }
      if (def.kind !== "write") return undefined;
      const step = this.stepOf(def.write);
      if (step) {
        const { read, by } = step;
        flowing.add(this.ssa.reaching.get(read)!);
        if (by.max < 0) min = Math.min(min, (this.lastLetThrough(read, -1) ?? -Infinity) + by.min);
        else max = Math.max(max, (this.lastLetThrough(read, 1) ?? Infinity) + by.max);
        continue;
      }
      const range = this.rangeOf(def.write.value);
      if (!range) return undefined;
      min = Math.min(min, range.min);
      max = Math.max(max, range.max);
    }
    return int32Range({ min, max });
  }

  /**
   * The last value on the way `direction` that a loop's condition has let through where `read` runs, or `undefined`
   * where none stops the counter on that way.
   */
  private lastLetThrough(read: IrValueId, direction: 1 | -1): number | undefined {
    const compare = this.conditionBefore(read);
    const relation = compare && RELATIONS.get(compare.op);
    if (!relation) return undefined;
    const header = this.ssa.reaching.get(read)!;
    const powerOnLeft = this.powerOf(compare.lhs, header);
    const power = powerOnLeft || this.powerOf(compare.rhs, header);
    if (power === 0) return undefined;
    // A square that is bounded from above bounds the counter on both ways.
    const way = power === 2 ? 1 : direction;
    const limit = this.limitOf(powerOnLeft ? compare.rhs : compare.lhs, way);
    if (limit === undefined) return undefined;
    const last = lastCounterValue(powerOnLeft ? relation : mirroredRelation(relation), limit, way);
    if (last === undefined || power === 1) return last;
    // The square may be rounded: that keeps the order of two squares, and the root of a rounded one is still its number.
    return last < 0 ? undefined : direction * Math.floor(Math.sqrt(last));
  }

  /** The comparison that let the value of `read` through in the same iteration. */
  private conditionBefore(read: IrValueId): IrInstrBinary | undefined {
    const header = this.ssa.reaching.get(read)!;
    if (header.kind !== "merge" || !header.loop || !this.guardedReads(header.loop).has(read)) return undefined;
    const compare = this.defs.get(header.loop.condValue);
    return compare?.kind === "binary" ? compare : undefined;
  }

  /** The reads in the part of `loop` that only runs after its condition held. A read behind the loop is not one. */
  private guardedReads(loop: IrLoop): ReadonlySet<IrValueId> {
    const known = this.guarded.get(loop);
    if (known) return known;
    const reads = new Set<IrValueId>();
    const update = loop.kind === "for.loop" ? loop.update : [];
    const runsFirst = loop.kind === "while.loop" && loop.postCond;
    for (const instr of runsFirst ? [] : [...loop.body, ...update]) {
      forEachInstrDeep(instr, (nested) => {
        if (nested.kind === "slot.read") reads.add(nested.result!);
      });
    }
    this.guarded.set(loop, reads);
    return reads;
  }

  /** 1 when `value` is the counter as `header` hands it out, 2 when it is its square, 0 when it is neither. */
  private powerOf(value: IrValueId, header: SlotDef): 0 | 1 | 2 {
    const isCounter = (operand: IrValueId): boolean => {
      const def = this.defs.get(operand);
      const read = def?.kind === "unary" && def.op === "f64.convert_i32_s" ? def.rand : operand;
      return this.ssa.reaching.get(read) === header;
    };
    if (isCounter(value)) return 1;
    const product = this.defs.get(value);
    const isSquare =
      product?.kind === "binary" && product.op === "f64.mul" && [product.lhs, product.rhs].every(isCounter);
    return isSquare ? 2 : 0;
  }

  /** The farthest a loop's bound can be on the way `direction`. A constant one may be a fraction. */
  private limitOf(bound: IrValueId, direction: 1 | -1): number | undefined {
    const range = this.rangeOf(bound);
    if (range) return direction > 0 ? range.max : range.min;
    const def = this.defs.get(bound);
    if (def?.kind !== "const" || def.value.kind !== "f64" || !Number.isFinite(def.value.value)) return undefined;
    return def.value.value;
  }
}

const INT32: IntegerRange = { min: I32_MIN, max: I32_MAX };
const ZERO: IntegerRange = { min: 0, max: 0 };

type RangeArithmetic = (left: IntegerRange, right: IntegerRange) => IntegerRange | undefined;

/** An i32 sum past int32 wraps, and has no range here. */
const ARITHMETIC: ReadonlyMap<string, RangeArithmetic> = new Map<string, RangeArithmetic>([
  ["f64.add", addRanges],
  ["f64.sub", subtractRanges],
  ["f64.mul", (left, right) => (canBeNegativeZero(left, right) ? undefined : multiplyRanges(left, right))],
  ["i32.add", (left, right) => int32Range(addRanges(left, right))],
  ["i32.sub", (left, right) => int32Range(subtractRanges(left, right))],
]);

/** Zero times a negative number is `-0`. A sum or a difference of integers never is. */
function canBeNegativeZero(left: IntegerRange, right: IntegerRange): boolean {
  const canBeZero = ({ min, max }: IntegerRange): boolean => min <= 0 && max >= 0;
  return (canBeZero(left) && right.min < 0) || (canBeZero(right) && left.min < 0);
}

const RELATIONS: ReadonlyMap<string, CounterRelation> = new Map([
  ["f64.lt", "lt"],
  ["f64.le", "le"],
  ["f64.gt", "gt"],
  ["f64.ge", "ge"],
  ["i32.lt_s", "lt"],
  ["i32.le_s", "le"],
  ["i32.gt_s", "gt"],
  ["i32.ge_s", "ge"],
]);
