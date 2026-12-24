// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Which integers a value of a function can be (#8667, #8891).
//
// The range of a value follows from its definition, and a read of a slot sees
// everything that flows to it in the SSA view. A value of a loop rests on
// itself there, so the ranges are found by a fixpoint: they start empty, each
// round adds what the rounds before it let through, and the last rounds take
// back what the widening of a merge added too much. A round goes through the
// function from its start to its end, and only the way back of a loop needs
// another one.
//
// Where a loop's condition let a read through in the same iteration, the
// condition bounds it. "The same read" is what the SSA view provides: the
// read and the condition's operand both have the loop's header merge as
// reaching definition, so no write lies between the header and either of them.

import {
  forEachInstrDeep,
  forEachNestedBuffer,
  type IrFunction,
  type IrInstr,
  type IrInstrBinary,
  type IrInstrBufferGet,
  type IrInstrGlobalGet,
  type IrValueId,
} from "../core/nodes.js";
import { counterRelationOf, I32_MAX, lastCounterValue, mirroredRelation } from "./counter-bounds.js";
import { exactRange, int32Range, type IntegerRange } from "./integer-range.js";
import { binaryRange, HOLDS, INT32, intrinsicRange, unaryRange } from "./operator-ranges.js";
import { isSameRange, RangeJoin, unionOfFound, type Found } from "./range-join.js";
import { slotSsaOf, type IrLoop, type SlotDef, type SlotSsa } from "./slot-ssa.js";

export type IrDefinitions = ReadonlyMap<IrValueId, IrInstr>;

/** The instruction defining each value of a function, in the order in which they get their values. */
export function definitionsOf(fn: IrFunction): IrDefinitions {
  const defs = new Map<IrValueId, IrInstr>();
  const walk = (buffer: readonly IrInstr[]): void => {
    for (const instr of buffer) {
      forEachNestedBuffer(instr, walk);
      if (instr.result !== null) defs.set(instr.result, instr);
    }
  };
  for (const { instrs } of fn.blocks) walk(instrs);
  return defs;
}

type SlotMerge = Extract<SlotDef, { kind: "merge" }>;

/** The ranges of the values of one function. */
export class IntegerRanges {
  readonly defs: IrDefinitions;
  private readonly ssa: SlotSsa | undefined;
  /** A value that is not in it has not been reached: it never runs, or its round is still to come. */
  private readonly values = new Map<IrValueId, Found>();
  private readonly merges = new Map<SlotMerge, RangeJoin>();
  /** What a round goes through: each value and each merge behind what flows to it, but for the way back of a loop. */
  private readonly steps: (IrInstr | SlotMerge)[] = [];
  private readonly guarded = new Map<IrLoop, ReadonlySet<IrValueId>>();

  constructor(
    fn: IrFunction,
    /** What a global or a buffer holds. */
    private readonly held: (read: IrInstrGlobalGet | IrInstrBufferGet) => Found | undefined,
  ) {
    this.defs = definitionsOf(fn);
    this.ssa = slotSsaOf(fn);
    for (const [value, def] of this.defs) {
      this.addMerges(this.ssa?.reaching.get(value));
      this.steps.push(def);
    }
    // The map grows while it is walked.
    for (const { inputs } of this.merges.keys()) for (const input of inputs) this.addMerges(input);
  }

  /** Adds what the ranges found so far let through, until nothing new comes. */
  grow(): void {
    while (this.runRound(true));
  }

  /** Takes back some of what the widening of a merge added too much, once nothing grows any more. */
  narrow(): void {
    this.runRound(false);
  }

  /** The integers `value` can be, or `undefined` when it may be anything else. */
  rangeOf(value: IrValueId): IntegerRange | undefined {
    return this.values.get(value) ?? undefined;
  }

  /** The one integer that `value` can be. */
  constantOf(value: IrValueId): number | undefined {
    const range = this.rangeOf(value);
    return range && range.min === range.max ? range.min : undefined;
  }

  /** Adds `def` and the merges in front of it. A recursion would use up the stack in a long function. */
  private addMerges(def: SlotDef | undefined): void {
    const isNew = (each: SlotDef | undefined): each is SlotMerge => each?.kind === "merge" && !this.merges.has(each);
    const waiting = [def].filter(isNew);
    for (let next = waiting.at(-1); next; next = waiting.at(-1)) {
      const inFront = next.inputs.slice(0, next.loop ? 1 : undefined).filter(isNew);
      waiting.push(...inFront);
      if (inFront.length > 0) continue;
      waiting.pop();
      if (!isNew(next)) continue;
      this.merges.set(next, new RangeJoin());
      this.steps.push(next);
    }
  }

  /** Answers whether a range changed. */
  private runRound(grows: boolean): boolean {
    let changed = false;
    for (const step of this.steps) {
      if (step.kind === "merge") {
        const flowing = unionOfFound(step.inputs.map((input) => this.arriving(input)));
        if (this.merges.get(step)!.update(flowing, grows)) changed = true;
        continue;
      }
      const next = this.rangeOfDefinition(step);
      if (next === undefined || isSameRange(this.values.get(step.result!), next)) continue;
      this.values.set(step.result!, next);
      changed = true;
    }
    return changed;
  }

  private arriving(def: SlotDef): Found | undefined {
    if (def.kind === "merge") return this.merges.get(def)!.found;
    return def.kind === "write" ? this.found(def.write.value) : null;
  }

  /** What `value` can be, or `undefined` as long as it has not been reached. */
  found(value: IrValueId): Found | undefined {
    return this.defs.has(value) ? this.values.get(value) : null;
  }

  private rangeOfDefinition(def: IrInstr): Found | undefined {
    switch (def.kind) {
      case "const": {
        if (def.value.kind !== "i32" && def.value.kind !== "f64") return null;
        const { value } = def.value;
        return (Object.is(value, -0) ? undefined : exactRange(value, value)) ?? null;
      }
      case "vec.len":
      case "string.len":
        return { min: 0, max: I32_MAX };
      case "buffer.get":
      case "global.get":
        return this.held(def);
      case "unary": {
        const operand = this.found(def.rand);
        return operand === undefined ? undefined : (unaryRange(def.op, operand ?? undefined) ?? null);
      }
      case "binary": {
        const left = this.found(def.lhs);
        const right = this.found(def.rhs);
        if (left === undefined || right === undefined) return undefined;
        if (right && int32Range(right) && this.isExactTest(def)) return HOLDS;
        return binaryRange(def, left ?? undefined, right ?? undefined) ?? null;
      }
      case "intrinsic": {
        const operands = def.args.map((arg) => this.found(arg));
        if (operands.includes(undefined)) return undefined;
        return (
          intrinsicRange(
            def.id,
            operands.map((operand) => operand ?? undefined),
          ) ?? null
        );
      }
      case "if": {
        const taken = [def.elseValue, def.thenValue][this.constantOf(def.cond) ?? -1];
        return taken === undefined
          ? unionOfFound([this.found(def.thenValue), this.found(def.elseValue)])
          : this.found(taken);
      }
      case "select":
        return unionOfFound([this.found(def.whenTrue), this.found(def.whenFalse)]);
      case "slot.read":
        return this.rangeOfRead(def.result!);
      default:
        return null;
    }
  }

  /** `f64(i32(x)) == x`, which holds for an `x` that is an int32: an index is tested that way. */
  private isExactTest({ op, lhs, rhs }: IrInstrBinary): boolean {
    const widened = this.defs.get(lhs);
    if (op !== "f64.eq" || widened?.kind !== "unary" || widened.op !== "f64.convert_i32_s") return false;
    const converted = this.defs.get(widened.rand);
    return converted?.kind === "unary" && converted.op === "i32.trunc_sat_f64_s" && converted.rand === rhs;
  }

  private rangeOfRead(read: IrValueId): Found | undefined {
    const def = this.ssa?.reaching.get(read);
    const range = def ? this.arriving(def) : null;
    if (!range) return range;
    let { min, max } = range;
    for (const compare of this.conditionsBefore(read)) {
      min = Math.max(min, this.lastLetThrough(read, compare, -1) ?? min);
      max = Math.min(max, this.lastLetThrough(read, compare, 1) ?? max);
    }
    // The condition cannot have held for any of them.
    return min <= max ? exactRange(min, max) : undefined;
  }

  /**
   * The last value of `read` on the way `direction` that `compare` lets through, or `undefined` where it does not bound
   * the read on that way.
   */
  private lastLetThrough(read: IrValueId, compare: IrInstrBinary, direction: 1 | -1): number | undefined {
    const relation = counterRelationOf(compare.op);
    if (!relation) return undefined;
    const header = this.ssa!.reaching.get(read)!;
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

  /** The comparisons that let the value of `read` through in the same iteration. */
  private conditionsBefore(read: IrValueId): readonly IrInstrBinary[] {
    const header = this.ssa!.reaching.get(read)!;
    if (header.kind !== "merge" || !header.loop || !this.guardedReads(header.loop).has(read)) return [];
    const conditions: IrInstrBinary[] = [];
    const held = [header.loop.condValue];
    for (const condition of held) {
      const def = this.defs.get(condition);
      if (def?.kind === "binary") conditions.push(def);
      // `a && b` holds where both do.
      else if (def?.kind === "if" && def.elseValue === def.cond) held.push(def.cond, def.thenValue);
    }
    return conditions;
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
      return this.ssa!.reaching.get(read) === header;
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
