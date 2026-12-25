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
// Behind a branch, its condition bounds the slots that it compared.

import {
  forEachNestedBuffer,
  type IrFunction,
  type IrInstr,
  type IrInstrBinary,
  type IrInstrBufferGet,
  type IrInstrGlobalGet,
  type IrInstrIf,
  type IrValueId,
} from "../core/nodes.js";
import { I32_MAX, lastCounterValue } from "./counter-bounds.js";
import { int32Range, multiplyRanges, rangeBetween, type IntegerRange } from "./integer-range.js";
import { binaryRange, HOLDS, INT32, intrinsicRange, unaryRange } from "./operator-ranges.js";
import { isSameRange, RangeJoin, unionOfFound, type Found } from "./range-join.js";
import { LoopGrowth, type KnownRanges } from "./loop-growth.js";
import { slotSsaOf, type IrLoop, type SlotDef, type SlotGuard, type SlotMerge, type SlotSsa } from "./slot-ssa.js";
import type { SlotTest } from "./slot-tests.js";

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

/** Where a slot gets a range of its own. */
type SlotPlace = SlotMerge | SlotGuard;

const isPlace = (def: SlotDef | IrInstr): def is SlotPlace => def.kind === "merge" || def.kind === "guarded";

/** A variable that another one is added to needs the bound of that one first, which may take a round of its own. */
const NARROWING_ROUNDS = 4;

/** The ranges of the values of one function. */
export class IntegerRanges {
  readonly defs: IrDefinitions;
  private readonly reaching: SlotSsa["reaching"];
  /** A value that is not in it has not been reached: it never runs, or its round is still to come. */
  private readonly values = new Map<IrValueId, Found>();
  private readonly places = new Map<SlotPlace, RangeJoin>();
  /** What a round goes through: each value and each place behind what flows to it, but for the way back of a loop. */
  private readonly steps: (IrInstr | SlotPlace)[] = [];

  constructor(
    fn: IrFunction,
    /** What a global or a buffer holds. */
    private readonly held: (read: IrInstrGlobalGet | IrInstrBufferGet) => Found | undefined,
  ) {
    this.defs = definitionsOf(fn);
    this.reaching = slotSsaOf(fn, this.defs)?.reaching ?? new Map();
    for (const [value, def] of this.defs) {
      this.addPlaces(this.reaching.get(value));
      this.steps.push(def);
    }
    // The map grows while it is walked.
    for (const place of this.places.keys()) if (place.kind === "merge") place.inputs.forEach(this.addPlaces, this);
  }

  /** Adds what the ranges found so far let through, until nothing new comes. */
  grow(): void {
    while (this.runRound());
  }

  /** Takes back some of what the widening of a merge added too much, once nothing grows any more. */
  narrow(): void {
    const headers = new Map<IrLoop, SlotMerge[]>();
    for (const place of this.places.keys()) {
      if (place.kind !== "merge" || !place.loop) continue;
      const ofLoop = headers.get(place.loop);
      if (ofLoop) ofLoop.push(place);
      else headers.set(place.loop, [place]);
    }
    const known: KnownRanges = {
      defs: this.defs,
      headers,
      reaching: this.reaching,
      rangeOf: (value) => this.rangeOf(value),
      rangeOfDef: (def) => this.arriving(def) ?? undefined,
      answersOf: (branch) => this.answersOf(branch),
    };
    for (let round = 0; round < NARROWING_ROUNDS && this.runRound(new LoopGrowth(known)); round++);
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

  /** The values that a branch can answer. */
  private answersOf({ cond, thenValue, elseValue }: IrInstrIf): readonly IrValueId[] {
    const taken = [elseValue, thenValue][this.constantOf(cond) ?? -1];
    return taken === undefined ? [thenValue, elseValue] : [taken];
  }

  /** Adds `def` and the places in front of it. A recursion would use up the stack in a long function. */
  private addPlaces(def: SlotDef | undefined): void {
    const isNew = (each: SlotDef): each is SlotPlace => isPlace(each) && !this.places.has(each);
    const waiting = (def ? [def] : []).filter(isNew);
    for (let next = waiting.at(-1); next; next = waiting.at(-1)) {
      const flowing = next.kind === "guarded" ? [next.def] : next.inputs.slice(0, next.loop ? 1 : undefined);
      const inFront = flowing.filter(isNew);
      waiting.push(...inFront);
      if (inFront.length > 0) continue;
      waiting.pop();
      if (!isNew(next)) continue;
      this.places.set(next, new RangeJoin());
      this.steps.push(next);
    }
  }

  /** One that narrows is told what the loops can add up to. Answers whether a range changed. */
  private runRound(growth?: LoopGrowth): boolean {
    let changed = false;
    for (const step of this.steps) {
      if (isPlace(step)) {
        if (this.updatePlace(step, growth)) changed = true;
        continue;
      }
      const next = this.rangeOfDefinition(step);
      if (next === undefined || isSameRange(this.values.get(step.result!), next)) continue;
      this.values.set(step.result!, next);
      changed = true;
    }
    return changed;
  }

  private updatePlace(place: SlotPlace, growth: LoopGrowth | undefined): boolean {
    const join = this.places.get(place)!;
    if (place.kind === "guarded") return join.update(this.letThrough(place), false);
    const flowing = unionOfFound(place.inputs.map((input) => this.arriving(input)));
    return growth ? join.update(this.withinGrowth(place, flowing, growth), false) : join.update(flowing, true);
  }

  /** `flowing`, as far as the passes of its loop can have moved the slot. */
  private withinGrowth(header: SlotMerge, flowing: Found | undefined, growth: LoopGrowth): Found | undefined {
    const grown = flowing && header.loop && !int32Range(flowing) ? growth.rangeOf(header) : undefined;
    return grown ? { min: Math.max(flowing!.min, grown.min), max: Math.min(flowing!.max, grown.max) } : flowing;
  }

  private arriving(def: SlotDef): Found | undefined {
    if (isPlace(def)) return this.places.get(def)!.found;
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
        return Number.isSafeInteger(value) && !Object.is(value, -0) ? { min: value, max: value } : null;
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
        if (right && this.isExactTest(def, right)) return HOLDS;
        return binaryRange(def, left ?? this.addendOf(def, "lhs"), right ?? this.addendOf(def, "rhs")) ?? null;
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
      case "if":
        return unionOfFound(this.answersOf(def).map((answer) => this.found(answer)));
      case "select":
        return unionOfFound([this.found(def.whenTrue), this.found(def.whenFalse)]);
      case "slot.read":
        return this.rangeOfRead(def.result!);
      default:
        return null;
    }
  }

  /**
   * (#9479) The integers that an operand adds which may be `-0`, a constant or a product with a zero: `-0` adds nothing. A
   * sum with an integer is `-0` in no case, and neither is a difference from one.
   */
  private addendOf(user: IrInstrBinary, side: "lhs" | "rhs"): IntegerRange | undefined {
    const isAddend = user.op === "f64.add" || (user.op === "f64.sub" && side === "rhs");
    if (!isAddend || !this.rangeOf(side === "lhs" ? user.rhs : user.lhs)) return undefined;
    const def = this.defs.get(user[side]);
    if (def?.kind === "const" && def.value.kind === "f64" && Object.is(def.value.value, -0)) return { min: 0, max: 0 };
    if (def?.kind !== "binary" || def.op !== "f64.mul") return undefined;
    const [left, right] = [this.rangeOf(def.lhs), this.rangeOf(def.rhs)];
    return left && right && multiplyRanges(left, right);
  }

  /** The two tests of an index: `trunc(x) == x` holds for an integer, and `f64(i32(x)) == x` for an int32. */
  private isExactTest({ op, lhs, rhs }: IrInstrBinary, tested: IntegerRange): boolean {
    const whole = this.defs.get(lhs);
    if (op !== "f64.eq" || whole?.kind !== "unary") return false;
    if (whole.op === "f64.trunc") return whole.rand === rhs;
    if (whole.op !== "f64.convert_i32_s" || !int32Range(tested)) return false;
    const converted = this.defs.get(whole.rand);
    return converted?.kind === "unary" && converted.op === "i32.trunc_sat_f64_s" && converted.rand === rhs;
  }

  private rangeOfRead(read: IrValueId): Found | undefined {
    const def = this.reaching.get(read);
    return def ? this.arriving(def) : null;
  }

  /** The integers of `def` that its test lets through. */
  private letThrough({ def, test }: SlotGuard): Found | undefined {
    const range = this.arriving(def);
    if (!range) return range;
    const bound = this.found(test.bound);
    if (bound === undefined) return undefined;
    const min = Math.max(range.min, lastLetThrough(test, this.limitOf(test, -1), -1) ?? range.min);
    const max = Math.min(range.max, lastLetThrough(test, this.limitOf(test, 1), 1) ?? range.max);
    // The test cannot have held for any of them.
    return min <= max ? rangeBetween(min, max) : undefined;
  }

  /** The farthest the bound of a test can be on the way `direction`. A constant one may be a fraction. */
  private limitOf({ bound, power }: SlotTest, direction: 1 | -1): number | undefined {
    const range = this.rangeOf(bound);
    // A square that is bounded from above bounds the slot on both ways.
    if (range) return direction > 0 || power === 2 ? range.max : range.min;
    const def = this.defs.get(bound);
    if (def?.kind !== "const" || def.value.kind !== "f64" || !Number.isFinite(def.value.value)) return undefined;
    return def.value.value;
  }
}

/** The last value of the slot on the way `direction` that `test` lets through, or `undefined` where it does not bound it. */
function lastLetThrough({ relation, power }: SlotTest, limit: number | undefined, direction: 1 | -1) {
  if (limit === undefined) return undefined;
  if (power === 1) return lastCounterValue(relation, limit, direction);
  const last = lastCounterValue(relation, limit, 1);
  // The square may be rounded: that keeps the order of two squares, and the root of a rounded one is still its number.
  // Below zero the root is NaN, and a range that ends there has no number, as no square is below zero.
  return last === undefined ? undefined : direction * Math.floor(Math.sqrt(last));
}
