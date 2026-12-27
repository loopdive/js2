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
  type IrInstrCall,
  type IrInstrGlobalGet,
  type IrInstrIf,
  type IrInstrSelect,
  type IrValueId,
} from "../core/nodes.js";
import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import { asVal } from "../core/types.js";
import { CheckedMagnitudes } from "./checked-magnitudes.js";
import { I32_MAX, lastCounterValue } from "./counter-bounds.js";
import {
  int32Range,
  integersOf,
  multiplyRanges,
  ONLY_NAN,
  rangeBetween,
  withoutNaN,
  type IntegerRange,
  type NumberRange,
} from "./integer-range.js";
import { rememberedByFunction } from "./function-answers.js";
import { binaryRange, HOLDS, intrinsicRange, quotientRange, unaryRange } from "./operator-ranges.js";
import { isSameRange, RangeJoin, unionOfFound, type Found } from "./range-join.js";
import { LoopGrowth, type KnownRanges } from "./loop-growth.js";
import { numberChoiceOf } from "./number-choices.js";
import { quotientOf, roundedQuotientOf, signedRemainderOf, type RoundedQuotient } from "./integer-divisions.js";
import { computeSlotSsa, type IrLoop, type SlotDef, type SlotGuard, type SlotMerge, type SlotSsa } from "./slot-ssa.js";
import { ByValue } from "./by-value.js";
import { NONE } from "../packed/packed-function.js";
import { readingOf } from "../packed/reading.js";
import type { SlotTest } from "./slot-tests.js";

export type IrDefinitions = ReadonlyMap<IrValueId, IrInstr>;

/** The instruction defining each value of a function, in the order in which they get their values. */
export const definitionsOf = rememberedByFunction((fn): IrDefinitions => {
  const packed = readingOf(fn);
  const defs = new ByValue<IrInstr>(packed.valueRange);
  const walk = (first: number): void => {
    for (let place = first; place !== NONE; place = packed.next[place]!) {
      const instr = packed.sources[place]!;
      if (packed.bufferCount[place]) {
        const nested: number[] = [];
        packed.forEachBuffer(place, (first) => nested.push(first));
        // The body of such a loop runs in front of its condition.
        if (instr.kind === "while.loop" && instr.postCond) nested.reverse();
        nested.forEach(walk);
      }
      if (instr.result !== null) defs.set(instr.result, instr);
    }
  };
  for (let block = 0; block < packed.blockCount; block++) walk(packed.blockFirst[block]!);
  return defs;
});

const testedSlotSsaOf = rememberedByFunction((fn) => computeSlotSsa(fn, definitionsOf(fn)));

/** Where a slot gets a range of its own. */
type SlotPlace = SlotMerge | SlotGuard;

const isPlace = (def: SlotDef | IrInstr): def is SlotPlace => def.kind === "merge" || def.kind === "guarded";

const RESTING_KINDS = [
  "buffer.get",
  "global.get",
  "call",
  "unary",
  "binary",
  "intrinsic",
  "if",
  "select",
  "slot.read",
] as const;

/** An instruction whose range rests on others, on a slot, or on what the program holds. */
type Resting = Extract<IrInstr, { kind: (typeof RESTING_KINDS)[number] }>;

const restsOnOthers = (instr: IrInstr): instr is Resting =>
  (RESTING_KINDS as readonly IrInstr["kind"][]).includes(instr.kind);

/** A variable that another one is added to needs the bound of that one first, which may take a round of its own. */
const NARROWING_ROUNDS = 4;

/** What the program lets a function read. */
export interface ProgramPlaces {
  stored(read: IrInstrGlobalGet | IrInstrBufferGet): Found | undefined;
  parameter(index: number): Found | undefined;
  result(call: IrInstrCall): Found | undefined;
  /** Nobody can tell whether the value is `-0` or `0`, so that its range has the integer 0 for both. */
  areZerosAlike(value: IrValueId): boolean;
}

/** The ranges of the values of one function. */
export class IntegerRanges {
  readonly defs: IrDefinitions;
  private readonly parameters: ReadonlyMap<IrValueId, number>;
  private readonly reaching: SlotSsa["reaching"];
  private readonly checked: CheckedMagnitudes;
  /** A value that is not in it has not been reached: it never runs, or its round is still to come. */
  private readonly values: ByValue<Found>;
  private readonly places = new Map<SlotPlace, RangeJoin>();
  /** What a round goes through: each value and each place behind what flows to it, but for the way back of a loop. */
  private readonly steps: (Resting | SlotPlace)[] = [];
  /** The first step that a way back flows to. Those in front of it have their ranges after one round. */
  private readonly firstOfLoops: number;

  constructor(
    fn: IrFunction,
    private readonly program: ProgramPlaces,
  ) {
    this.defs = definitionsOf(fn);
    this.parameters = new Map(fn.params.map(({ value }, index) => [value, index]));
    this.reaching = testedSlotSsaOf(fn)?.reaching ?? new Map();
    this.values = new ByValue(fn.valueCount);
    for (const [value, def] of this.defs) {
      this.addPlaces(this.reaching.get(value));
      if (restsOnOthers(def)) this.steps.push(def);
      else this.values.set(value, this.rangeByItself(def));
    }
    this.checked = new CheckedMagnitudes(fn, this.defs, this.reaching, (value) => this.rangeOf(value));
    // The map grows while it is walked.
    for (const place of this.places.keys()) if (place.kind === "merge") place.inputs.forEach(this.addPlaces, this);
    const ofLoop = this.steps.findIndex((step) => step.kind === "merge" && step.loop);
    this.firstOfLoops = ofLoop < 0 ? this.steps.length : ofLoop;
  }

  /** Adds what the ranges found so far let through, until nothing new comes. */
  grow(): void {
    for (let from = 0; this.runRound(from); from = this.firstOfLoops);
    if (preparedValidationEnabled() && this.runRound(0)) throw new Error("value ranges: a step reads a later one");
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
      rangeOfDef: (def) => withoutNaN(this.arriving(def)),
      answersOf: (branch) => this.answersOf(branch),
    };
    let from = 0;
    for (let round = 0; round < NARROWING_ROUNDS && this.runRound(from, new LoopGrowth(known)); round++)
      from = this.firstOfLoops;
  }

  /** The integers `value` can be, or `undefined` when it may be anything else. */
  rangeOf(value: IrValueId): IntegerRange | undefined {
    return withoutNaN(this.found(value));
  }

  /** Whether nothing tells `-0` from 0 in `value`, so that a range with 0 may stand for both. */
  areZerosAlike(value: IrValueId): boolean {
    return this.program.areZerosAlike(value);
  }

  /** The integers `value` can be beside NaN, or `undefined` when it may be anything else. */
  numbersOf(value: IrValueId): NumberRange | undefined {
    return this.found(value) ?? undefined;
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

  /**
   * Goes through the steps from the one at `from` on. One that narrows is told what the loops can add up to. Answers whether
   * a range changed.
   */
  private runRound(from: number, growth?: LoopGrowth): boolean {
    let changed = false;
    for (let index = from; index < this.steps.length; index++) {
      const step = this.steps[index]!;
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
    const integers = withoutNaN(flowing);
    const grown = integers && header.loop && !int32Range(integers) ? growth.rangeOf(header) : undefined;
    return grown ? { min: Math.max(integers!.min, grown.min), max: Math.min(integers!.max, grown.max) } : flowing;
  }

  private arriving(def: SlotDef): Found | undefined {
    if (isPlace(def)) return this.places.get(def)!.found;
    return def.kind === "write" ? this.found(def.write.value) : null;
  }

  /** What `value` can be, or `undefined` as long as it has not been reached. */
  found(value: IrValueId): Found | undefined {
    if (this.defs.has(value)) return this.values.get(value);
    const parameter = this.parameters.get(value);
    return parameter === undefined ? null : this.program.parameter(parameter);
  }

  /** The range of a value that rests on no other. */
  private rangeByItself(def: IrInstr): Found {
    if (def.kind === "vec.len" || def.kind === "string.len") return { min: 0, max: I32_MAX };
    if (def.kind !== "const") return null;
    if (def.value.kind !== "i32" && def.value.kind !== "f64" && def.value.kind !== "i64") return null;
    const value = Number(def.value.value);
    if (Number.isNaN(value)) return ONLY_NAN;
    const isNegativeZero = Object.is(value, -0) && !this.areZerosAlike(def.result!);
    return Number.isInteger(value) && !isNegativeZero ? rangeBetween(value, value) : null;
  }

  private rangeOfDefinition(def: Resting): Found | undefined {
    const { areZerosAlike } = this.program;
    switch (def.kind) {
      case "buffer.get":
      case "global.get":
        return this.program.stored(def);
      case "call":
        return this.program.result(def);
      case "unary": {
        const quotient = roundedQuotientOf(def, this.defs);
        if (quotient) return this.rangeOfQuotient(quotient, areZerosAlike(def.result!));
        const operand = this.found(def.rand);
        if (operand === undefined) return undefined;
        return unaryRange(def.op, operand ?? undefined, areZerosAlike(def.result!)) ?? null;
      }
      case "binary": {
        const left = this.found(def.lhs);
        const right = this.found(def.rhs);
        if (left === undefined || right === undefined) return undefined;
        if (this.isExactTest(def, withoutNaN(right))) return HOLDS;
        const zerosAreAlike = areZerosAlike(def.result!);
        // The remainder has the sign of its dividend, but for its zeros.
        if (zerosAreAlike && signedRemainderOf(def, this.defs)) return left;
        const cutQuotient = this.rangeOfCutQuotient(def);
        if (cutQuotient) return cutQuotient;
        const [lhs, rhs] = [left ?? this.addendOf(def, "lhs"), right ?? this.addendOf(def, "rhs")];
        return binaryRange(def, lhs, rhs, zerosAreAlike) ?? null;
      }
      case "intrinsic": {
        const operands = def.args.map((arg) => this.found(arg));
        if (operands.includes(undefined)) return undefined;
        return intrinsicRange(def.id, operands.map(withoutNaN)) ?? null;
      }
      case "if":
        // Which arm runs is not known yet, and one that never does would stay in the range.
        if (this.found(def.cond) === undefined) return undefined;
        return unionOfFound(this.answersOf(def).map((answer) => this.found(answer)));
      case "select":
        return this.rangeOfSelect(def);
      case "slot.read":
        return this.rangeOfRead(def.result!);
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

  /** A choice that a magnitude or an extreme became has the range of that one. An i32 one past int32 wraps. */
  private rangeOfSelect(select: IrInstrSelect): Found | undefined {
    const [whenTrue, whenFalse] = [this.found(select.whenTrue), this.found(select.whenFalse)];
    const either = unionOfFound([whenTrue, whenFalse]);
    const choice = numberChoiceOf(select, this.defs);
    if (!choice || whenTrue === undefined || whenFalse === undefined) return either;
    const range =
      choice.kind === "extreme"
        ? intrinsicRange(choice.id, [whenTrue, whenFalse].map(withoutNaN))
        : unaryRange("f64.abs", whenTrue ?? undefined, true);
    return (asVal(select.resultType!)?.kind === "i32" ? int32Range(withoutNaN(range)) : range) ?? either;
  }

  private rangeOfQuotient({ rounding, lhs, rhs }: RoundedQuotient, areZerosAlike: boolean): Found | undefined {
    const [left, right] = [this.found(lhs), this.found(rhs)];
    if (left === undefined || right === undefined) return undefined;
    return quotientRange(rounding, withoutNaN(left), withoutNaN(right), areZerosAlike) ?? null;
  }

  /** `a / b | 0` cuts off the fraction too, as long as the quotient is an int32. */
  private rangeOfCutQuotient({ op, lhs, rhs }: IrInstrBinary): IntegerRange | undefined {
    const quotient = op === "js.bitor" && this.constantOf(rhs) === 0 ? quotientOf(lhs, this.defs) : undefined;
    return quotient && int32Range(withoutNaN(this.rangeOfQuotient({ ...quotient, rounding: "f64.trunc" }, true)));
  }

  /** The two tests of an index: `trunc(x) == x` holds for an integer, and `f64(i32(x)) == x` for an int32. */
  private isExactTest({ op, lhs, rhs }: IrInstrBinary, tested: IntegerRange | undefined): boolean {
    const whole = this.defs.get(lhs);
    if (!tested || op !== "f64.eq" || whole?.kind !== "unary") return false;
    if (whole.op === "f64.trunc") return whole.rand === rhs;
    if (whole.op !== "f64.convert_i32_s" || !int32Range(tested)) return false;
    const converted = this.defs.get(whole.rand);
    return converted?.kind === "unary" && converted.op === "i32.trunc_sat_f64_s" && converted.rand === rhs;
  }

  private rangeOfRead(read: IrValueId): Found | undefined {
    const def = this.reaching.get(read);
    return def ? this.arriving(def) : null;
  }

  /** The numbers of `def` that its test lets through. */
  private letThrough({ def, test }: SlotGuard): Found | undefined {
    const found = this.arriving(def);
    if (!found) return found;
    if (this.found(test.bound) === undefined) return undefined;
    const integers = integersOf(found);
    const passing = integers && this.withinLimits(integers, test);
    if (!found.orNaN || test.excludesNaN) return passing;
    return passing ? { ...passing, orNaN: true } : ONLY_NAN;
  }

  /** The numbers of `range` that `test` lets through, if there are any. */
  private withinLimits(range: IntegerRange, test: SlotTest): IntegerRange | undefined {
    const min = Math.max(range.min, lastLetThrough(test, this.limitOf(test, -1), -1) ?? range.min);
    const max = Math.min(range.max, lastLetThrough(test, this.limitOf(test, 1), 1) ?? range.max);
    // What is not equal to an integer inside the range leaves a gap there.
    const excluded = test.relation === "ne" && test.power === 1 ? this.constantOf(test.bound) : undefined;
    const passing = { min: min === excluded ? min + 1 : min, max: max === excluded ? max - 1 : max };
    return passing.min <= passing.max ? rangeBetween(passing.min, passing.max) : undefined;
  }

  /**
   * The farthest the bound of a test can be on the way `direction`. It may be a fraction where the bound is a constant,
   * or where a branch in front of the test has checked it.
   */
  private limitOf({ comparison, bound, power, excludesNaN }: SlotTest, direction: 1 | -1): number | undefined {
    const found = this.numbersOf(bound);
    const range = found && excludesNaN ? integersOf(found) : withoutNaN(found);
    // A square that is bounded from above bounds the slot on both ways.
    const isUpper = direction > 0 || power === 2;
    if (range) return isUpper ? range.max : range.min;
    const def = this.defs.get(bound);
    if (def?.kind === "const")
      return def.value.kind === "f64" && Number.isFinite(def.value.value) ? def.value.value : undefined;
    const magnitude = this.checked.at(comparison, bound);
    return magnitude === undefined || isUpper ? magnitude : -magnitude;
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
