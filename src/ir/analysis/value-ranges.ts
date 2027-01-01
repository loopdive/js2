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

import { IR_CLOSURE_ARGUMENTS_LENGTH } from "../core/closure-invocation-callables.js";
import { observedBound } from "./observed-bound.js";
import { INSTRUCTION_KINDS } from "../core/instruction-fields.js";
import { calledIntrinsic } from "../core/node-questions.js";
import type {
  IrFunction,
  IrInstr,
  IrInstrBinary,
  IrInstrBufferGet,
  IrInstrCall,
  IrInstrGlobalGet,
  IrInstrIntrinsic,
  IrInstrUnary,
  IrValueId,
} from "../core/nodes.js";
import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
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
import { comparedNumbers, testedConversion } from "./index-variables.js";
import { binaryRange, HOLDS, INT32, intrinsicRange, quotientRange, unaryRange } from "./operator-ranges.js";
import { isSameRange, RangeJoin, unionOfFound, type Found } from "./range-join.js";
import { LoopGrowth, type KnownRanges } from "./loop-growth.js";
import { OrderedDistances, rangeBetweenEnds } from "./ordered-distance.js";
import { numberChoiceOf } from "./number-choices.js";
import { isQuotient, roundedQuotientOf, signedRemainderOf } from "./integer-divisions.js";
import { computeSlotSsa, type IrLoop, type SlotDef, type SlotGuard, type SlotMerge, type SlotSsa } from "./slot-ssa.js";
import { ByValue } from "./by-value.js";
import { Held, Kind, Op } from "../packed/codes.js";
import { NONE } from "../packed/packed-function.js";
import { definitionsIn, type Definitions } from "../packed/definitions.js";
import type { SlotTest } from "./slot-tests.js";

export type IrDefinitions = ReadonlyMap<IrValueId, IrInstr>;

/** The instruction defining each value of a function, in the order in which they get their values. */
export const definitionsOf = rememberedByFunction((fn): IrDefinitions => {
  const definitions = definitionsIn(fn);
  const defs = new ByValue<IrInstr>(definitions.range);
  for (const value of definitions.order as Iterable<IrValueId>) defs.set(value, definitions.get(value)!);
  return defs;
});

const testedSlotSsaOf = rememberedByFunction((fn) => computeSlotSsa(fn, definitionsIn(fn)));

/** Where a slot gets a range of its own. */
type SlotPlace = SlotMerge | SlotGuard;

const isPlace = (def: SlotDef): def is SlotPlace => def.kind === "merge" || def.kind === "guarded";

/** 1 for a kind whose range rests on others, on a slot, or on what the program holds. */
const RESTS_ON_OTHERS = new Uint8Array(INSTRUCTION_KINDS.length);
for (const kind of [
  "buffer.get",
  "global.get",
  "call",
  "unary",
  "binary",
  "intrinsic",
  "if",
  "select",
  "slot.read",
] as const)
  RESTS_ON_OTHERS[Kind[kind]] = 1;

/** The constants that have a range. */
const NUMBERS: ReadonlySet<number> = new Set([Held.i32, Held.i64, Held.f64]);

type Rounding = "f64.floor" | "f64.trunc";

const isLoopMerge = (place: SlotPlace): place is SlotMerge & { readonly loop: IrLoop } =>
  place.kind === "merge" && place.loop !== undefined;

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
  readonly defs: Definitions;
  private readonly parameters: ReadonlyMap<IrValueId, number>;
  /** Behind the tests in front of each read. */
  readonly reaching: SlotSsa["reaching"];
  private readonly checked: CheckedMagnitudes;
  private readonly distances: OrderedDistances;
  /** A value that is not in it has not been reached: it never runs, or its round is still to come. */
  private readonly values: (Found | undefined)[];
  private readonly places = new Map<SlotPlace, RangeJoin>();
  /** The same places, in the order in which they were added. */
  private readonly placeList: SlotPlace[] = [];
  /**
   * What a round goes through: each value and each place behind what flows to it, but for the way back of a loop. A place
   * is `~index` in `placeList`.
   */
  private readonly steps: number[] = [];
  /** The first step that a way back flows to. Those in front of it have their ranges after one round. */
  private readonly firstOfLoops: number;

  constructor(
    fn: IrFunction,
    private readonly program: ProgramPlaces,
  ) {
    this.defs = definitionsIn(fn);
    this.parameters = new Map(fn.params.map(({ value }, index) => [value, index]));
    this.reaching = testedSlotSsaOf(fn)?.reaching ?? new Map();
    this.values = new Array<Found | undefined>(this.defs.range).fill(undefined);
    for (const value of this.defs.order as Iterable<IrValueId>) {
      const kind = this.defs.kindOf(value);
      if (kind === Kind["slot.read"]) this.addPlaces(this.reaching.get(value));
      if (RESTS_ON_OTHERS[kind]) this.steps.push(value);
      else this.values[value] = this.rangeByItself(value, kind);
    }
    this.distances = new OrderedDistances(this.defs, this.reaching);
    this.checked = new CheckedMagnitudes(fn, this.defs, this.reaching, (value) => this.rangeOf(value));
    // The list grows while it is walked.
    for (const place of this.placeList) if (place.kind === "merge") place.inputs.forEach(this.addPlaces, this);
    const ofLoop = this.steps.findIndex((step) => step < 0 && isLoopMerge(this.placeList[~step]!));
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
    for (const place of this.placeList) {
      if (!isLoopMerge(place)) continue;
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
  private answersOf(branch: IrValueId): readonly IrValueId[] {
    const [thenValue, elseValue] = [this.defs.operandOf(branch, 1), this.defs.operandOf(branch, 2)];
    const taken = [elseValue, thenValue][this.constantOf(this.defs.operandOf(branch, 0)) ?? -1];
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
      this.steps.push(~this.placeList.length);
      this.placeList.push(next);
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
      if (step < 0) {
        if (this.updatePlace(this.placeList[~step]!, growth)) changed = true;
        continue;
      }
      const next = this.rangeOfDefinition(step as IrValueId);
      if (next === undefined || isSameRange(this.values[step], next)) continue;
      this.values[step] = next;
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
    if (this.defs.kindOf(value) !== NONE) return this.values[value];
    const parameter = this.parameters.get(value);
    return parameter === undefined ? null : this.program.parameter(parameter);
  }

  /** The range of a value that rests on no other. */
  private rangeByItself(value: IrValueId, kind: number): Found {
    if (kind === Kind["vec.len"] || kind === Kind["string.len"]) return { min: 0, max: I32_MAX };
    if (!NUMBERS.has(this.defs.constantIn(value))) return null;
    if (observedBound) {
      const instr = this.defs.get(value);
      if (instr?.kind === "const" && instr.value === observedBound.literal) return observedBound.range;
    }
    const number = this.defs.constantOf(value);
    if (Number.isNaN(number)) return ONLY_NAN;
    const isNegativeZero = Object.is(number, -0) && !this.areZerosAlike(value);
    return Number.isInteger(number) && !isNegativeZero ? rangeBetween(number, number) : null;
  }

  private rangeOfDefinition(value: IrValueId): Found | undefined {
    const { defs, program } = this;
    switch (defs.kindOf(value)) {
      case Kind["buffer.get"]:
      case Kind["global.get"]:
        return program.stored(defs.get(value) as IrInstrBufferGet | IrInstrGlobalGet);
      case Kind.call: {
        const call = defs.get(value) as IrInstrCall;
        // The frame publishes an i32 count, widened to f64 on entry. A loop
        // over it needs no second copy to check whether the bound is finite.
        return calledIntrinsic(call) === IR_CLOSURE_ARGUMENTS_LENGTH ? INT32 : program.result(call);
      }
      case Kind.unary:
        return this.rangeOfUnary(value);
      case Kind.binary:
        return this.rangeOfBinary(value);
      case Kind.intrinsic: {
        const { id, args } = defs.get(value) as IrInstrIntrinsic;
        const operands = args.map((arg) => this.found(arg));
        if (operands.includes(undefined)) return undefined;
        return intrinsicRange(id, operands.map(withoutNaN)) ?? null;
      }
      case Kind.if:
        // Which arm runs is not known yet, and one that never does would stay in the range.
        if (this.found(defs.operandOf(value, 0)) === undefined) return undefined;
        return unionOfFound(this.answersOf(value).map((answer) => this.found(answer)));
      case Kind.select:
        return this.rangeOfSelect(value);
      default:
        return this.rangeOfRead(value);
    }
  }

  private rangeOfUnary(value: IrValueId): Found | undefined {
    const { defs } = this;
    const areZerosAlike = this.areZerosAlike(value);
    const { op, rand } = defs.get(value) as IrInstrUnary;
    const quotient = roundedQuotientOf(value, defs);
    if (quotient !== undefined) return this.rangeOfQuotient(op as Rounding, quotient, areZerosAlike);
    const operand = this.found(rand);
    if (operand === undefined) return undefined;
    return unaryRange(op, operand ?? undefined, areZerosAlike) ?? null;
  }

  private rangeOfBinary(value: IrValueId): Found | undefined {
    const { defs } = this;
    const [lhs, rhs] = [defs.operandOf(value, 0), defs.operandOf(value, 1)];
    const [left, right] = [this.found(lhs), this.found(rhs)];
    if (left === undefined || right === undefined) return undefined;
    if (this.isExactTest(value)) return HOLDS;
    const zerosAreAlike = this.areZerosAlike(value);
    // The remainder has the sign of its dividend, but for its zeros.
    if (zerosAreAlike && signedRemainderOf(value, defs) !== undefined) return left;
    const cutQuotient = this.rangeOfCutQuotient(value);
    if (cutQuotient) return cutQuotient;
    const betweenEnds = this.rangeOfMidpoint(value);
    if (betweenEnds) return betweenEnds;
    const range = binaryRange(
      defs.get(value) as IrInstrBinary,
      left ?? this.addendOf(value, 0),
      right ?? this.addendOf(value, 1),
      zerosAreAlike,
    );
    if (!range || range.min >= 0 || range.max < 0 || !this.distances.has(value)) return range ?? null;
    return { min: 0, max: range.max };
  }

  private rangeOfMidpoint(value: IrValueId): IntegerRange | undefined {
    const [low, high] = this.distances.endsAround(value)?.map((end) => this.rangeOf(end)) ?? [];
    return low && high && rangeBetweenEnds(low, high);
  }

  /**
   * (#9479) The integers that an operand adds which may be `-0`, a constant or a product with a zero: `-0` adds nothing. A
   * sum with an integer is `-0` in no case, and neither is a difference from one.
   */
  private addendOf(user: IrValueId, side: 0 | 1): IntegerRange | undefined {
    const { defs } = this;
    const operator = defs.operationOf(user);
    const isAddend = operator === Op["f64.add"] || (operator === Op["f64.sub"] && side === 1);
    if (!isAddend || !this.rangeOf(defs.operandOf(user, 1 - side))) return undefined;
    const addend = defs.operandOf(user, side);
    if (defs.constantIn(addend) === Held.f64 && Object.is(defs.constantOf(addend), -0)) return { min: 0, max: 0 };
    if (defs.operationOf(addend) !== Op["f64.mul"]) return undefined;
    const [left, right] = [this.rangeOf(defs.operandOf(addend, 0)), this.rangeOf(defs.operandOf(addend, 1))];
    return left && right && multiplyRanges(left, right);
  }

  /** A choice that a magnitude or an extreme became has the range of that one. An i32 one past int32 wraps. */
  private rangeOfSelect(select: IrValueId): Found | undefined {
    const { defs } = this;
    const [whenTrue, whenFalse] = [this.found(defs.operandOf(select, 1)), this.found(defs.operandOf(select, 2))];
    const either = unionOfFound([whenTrue, whenFalse]);
    const choice = numberChoiceOf(select, defs);
    if (!choice || whenTrue === undefined || whenFalse === undefined) return either;
    const range =
      choice.kind === "extreme"
        ? intrinsicRange(choice.id, [whenTrue, whenFalse].map(withoutNaN))
        : unaryRange("f64.abs", whenTrue ?? undefined, true);
    const held = defs.heldIn(select);
    const isWord = held === Held.i32 || held === Held.truth;
    return (isWord ? int32Range(withoutNaN(range)) : range) ?? either;
  }

  /** `quotient`, a division, as `rounding` leaves it. */
  private rangeOfQuotient(rounding: Rounding, quotient: IrValueId, areZerosAlike: boolean): Found | undefined {
    const { defs } = this;
    const [left, right] = [this.found(defs.operandOf(quotient, 0)), this.found(defs.operandOf(quotient, 1))];
    if (left === undefined || right === undefined) return undefined;
    return quotientRange(rounding, withoutNaN(left), withoutNaN(right), areZerosAlike) ?? null;
  }

  /** `a / b | 0` cuts off the fraction too, as long as the quotient is an int32. */
  private rangeOfCutQuotient(value: IrValueId): IntegerRange | undefined {
    const { defs } = this;
    if (defs.operationOf(value) !== Op["js.bitor"] || this.constantOf(defs.operandOf(value, 1)) !== 0) return undefined;
    const quotient = defs.operandOf(value, 0);
    return !isQuotient(quotient, defs)
      ? undefined
      : int32Range(withoutNaN(this.rangeOfQuotient("f64.trunc", quotient, true)));
  }

  /**
   * The two tests of an index: `trunc(x) == x` holds for an integer, and `f64(i32(x)) == x` for an int32. (#10720) So they do
   * for the bits of both sides, because a range has no `-0` where something tells it from 0.
   */
  private isExactTest(value: IrValueId): boolean {
    const { defs } = this;
    const compared = comparedNumbers(value, defs);
    if (!compared) return false;
    const [whole, tested] = compared;
    const range = this.rangeOf(tested);
    if (!range) return false;
    if (defs.operandUnder(Op["f64.trunc"], whole) === tested) return true;
    return int32Range(range) !== undefined && testedConversion(value, defs) !== undefined;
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
    if (this.defs.kindOf(bound) === Kind.const) {
      const constant = this.defs.constantIn(bound) === Held.f64 ? this.defs.constantOf(bound) : NaN;
      return Number.isFinite(constant) ? constant : undefined;
    }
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
