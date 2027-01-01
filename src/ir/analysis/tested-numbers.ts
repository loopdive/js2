// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { I31_DIFFERENCE_MISS } from "../../shared/contracts/dynamic-operator-helpers.js";
import { calledIntrinsic } from "../core/node-questions.js";
import type { IrInstr, IrInstrIntrinsic } from "../core/nodes.js";
import { Kind, Op } from "../packed/codes.js";
import { Part } from "../packed/fixed-parts.js";
import { NUMBER_UNBOX, operation } from "../packed/operations.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";

export const NUMBER_TEST = operation("js.value.is_number");
const SHORTCUT = operation("js.value.try_i31_difference");

/** A number test or an unbox. */
export const isNumberReader = (instr: IrInstr): instr is IrInstrIntrinsic =>
  instr.kind === "intrinsic" && !instr.provider && ["js.value.is_number", "js.number.unbox"].includes(instr.id);

/**
 * (#9114) Whether `instr` is the comparison of two small integers and `atHand` has both. It is only a shortcut:
 * with both numbers at hand it may miss and needs no box. With one of them, the test and the unbox of the other cost more.
 */
export const isNeedlessShortcut = (
  packed: PackedFunction,
  instr: number,
  atHand: { has(value: number): boolean },
): boolean =>
  packed.operationOf(instr) === SHORTCUT &&
  atHand.has(packed.operandOf(instr, 0)) &&
  atHand.has(packed.operandOf(instr, 1));

/** What such a comparison becomes: the answer that leaves it to the one of the numbers. */
export const missedShortcut = ({ result, resultType, site }: IrInstr): IrInstr => ({
  kind: "const",
  value: { kind: "i32", value: I31_DIFFERENCE_MISS },
  result,
  resultType,
  site,
});

export interface NumberTests {
  /** The candidates that a number test, an unbox or a copy reads. */
  readonly tested: ReadonlySet<number>;
  /** How often about each candidate would get a box, for a use where no test of it failed. */
  readonly boxes: ReadonlyMap<number, number>;
  /** How often about each copy runs. */
  readonly copies: ReadonlyMap<number, number>;
  /** The values that a condition tests, itself or as part of a conjunction. */
  readonly of: ReadonlyMap<number, readonly number[]>;
}

const ELEMENT_CALLS = ["js.object.typed-array-read-number", "js.object.typed-array-write-number"];
const NO_VALUES: readonly number[] = [];

/**
 * (#9058) The key and the value of an access where its object turned out to have no typed array element there
 * (`dynamic-typed-element-sites.ts`). The general access that follows takes them boxed. An ordinary array's key is a
 * number there too and gets its box, which costs little next to that access. Where `typedElementOr` writes other
 * instructions than {@link note} knows, only this estimate is off: every use still gets the box it needs.
 */
class ElementMisses {
  /** By a number that an `if` makes of a tested value (`numberOrNaN`): that value. */
  readonly #numbersOf = new Map<number, readonly number[]>();
  /** By the result of an element call, and by each condition made of it: the values that take the general access. */
  readonly #misses = new Map<number, readonly number[]>();

  constructor(
    private readonly packed: PackedFunction,
    private readonly testsOf: ReadonlyMap<number, readonly number[]>,
  ) {}

  of(cond: number): readonly number[] {
    return this.#misses.get(cond) ?? NO_VALUES;
  }

  note(instr: number, operation: number): void {
    const { packed } = this;
    const result = packed.result[instr]!;
    if (operation === Kind.if) {
      const tests = this.testsOf.get(packed.operandOf(instr, 0)) ?? NO_VALUES;
      const misses = this.of(packed.operandOf(instr, 1));
      this.#numbersOf.set(result, tests);
      if (misses.length > 0) this.#misses.set(result, [...misses, ...tests]);
    } else if (operation === Kind.call && ELEMENT_CALLS.includes(calledIntrinsic(packed.sources[instr]!) ?? ""))
      this.#misses.set(result, this.#numbersOf.get(packed.operandOf(instr, 1)) ?? NO_VALUES);
    else if (operation === Op["f64.eq"] && packed.operandOf(instr, 0) === packed.operandOf(instr, 1))
      this.#misses.set(result, this.of(packed.operandOf(instr, 0)));
  }
}

/** A loop counts as this many passes, an arm of an `if` as run this often, so that both arms together run once. */
const LOOP_WEIGHT = 8;
const ARM_WEIGHT = 0.5;

/**
 * (#9048) Which of `candidates` a number test, an unbox or a copy into one of `slots` reads, and what the other uses
 * cost when a candidate has its number apart: one behind a failed test or a missed typed array element in the same
 * region hardly ever makes a box, any other makes one each time it runs, which the loops and arms around it tell (#9066).
 * A write to one of `slots` takes the parts of the value over.
 */
export const testedAsNumbers = (
  packed: PackedFunction,
  candidates: ReadonlySet<number>,
  slots: ReadonlySet<number> = new Set(),
): NumberTests => new TestWalk(packed, candidates, slots);

class TestWalk implements NumberTests {
  readonly tested = new Set<number>();
  readonly boxes = new Map<number, number>();
  readonly copies = new Map<number, number>();
  readonly of = new Map<number, readonly number[]>();
  readonly #misses: ElementMisses;
  /** The values whose test failed on the way here. */
  readonly #failed: number[] = [];
  /** The block, loop or other region that arms alone lead up to, here and at each candidate. */
  #region = 0;
  #regionCount = 0;
  readonly #homes = new Map<number, number>();
  #weight = 1;

  constructor(
    private readonly packed: PackedFunction,
    private readonly candidates: ReadonlySet<number>,
    private readonly slots: ReadonlySet<number>,
  ) {
    this.#misses = new ElementMisses(packed, this.of);
    for (let block = 0; block < packed.blockCount; block++) {
      this.#visitRegion(packed.blockFirst[block]!);
      const start = packed.blockUses[block]!;
      for (let use = start; use < start + packed.blockUseCount[block]!; use++) this.#use(packed.operands[use]!);
    }
  }

  #use(value: number): void {
    if (!this.candidates.has(value)) return;
    if (this.#failed.includes(value) && this.#homes.get(value) === this.#region) return;
    this.boxes.set(value, (this.boxes.get(value) ?? 0) + this.#weight);
  }

  #visitRegion(first: number): void {
    const outer = this.#region;
    this.#region = ++this.#regionCount;
    this.#visitBuffer(first);
    this.#region = outer;
  }

  #visitBuffer(first: number): void {
    const { next } = this.packed;
    for (let instr = first; instr !== NONE; instr = next[instr]!) this.#visit(instr);
  }

  #visit(instr: number): void {
    const { packed } = this;
    const outside = this.#weight;
    const operation = packed.operationOf(instr);
    const flags = packed.flagsOf(instr);
    const result = packed.result[instr]!;
    if (operation === NUMBER_TEST || operation === NUMBER_UNBOX) {
      const value = packed.operandOf(instr, 0);
      if (this.candidates.has(value)) this.tested.add(value);
      this.of.set(result, [value]);
    } else if (flags & Part.isBranch) this.#visitBranch(instr, (flags & Part.isIf) !== 0);
    else {
      if (operation === Op["i32.and"]) this.#joinTests(instr);
      this.#visitUses(instr, operation);
      if (flags & Part.isLoop) this.#weight *= LOOP_WEIGHT;
      for (let place = 0; place < packed.bufferCount[instr]!; place++) this.#visitRegion(packed.bufferOf(instr, place));
    }
    this.#misses.note(instr, operation);
    this.#weight = outside;
    if (this.candidates.has(result)) this.#homes.set(result, this.#region);
  }

  #visitBranch(branch: number, hasValue: boolean): void {
    const { packed } = this;
    const condition = packed.operandOf(branch, 0);
    this.#weight *= ARM_WEIGHT;
    this.#visitBuffer(packed.bufferOf(branch, 0));
    if (hasValue) this.#use(packed.operandOf(branch, 1));
    const depth = this.#failed.length;
    this.#failed.push(...(this.of.get(condition) ?? NO_VALUES), ...this.#misses.of(condition));
    this.#visitBuffer(packed.bufferOf(branch, 1));
    if (hasValue) this.#use(packed.operandOf(branch, 2));
    this.#failed.length = depth;
  }

  #joinTests(and: number): void {
    const { packed, of } = this;
    const [left, right] = [of.get(packed.operandOf(and, 0)), of.get(packed.operandOf(and, 1))];
    of.set(packed.result[and]!, [...(left ?? NO_VALUES), ...(right ?? NO_VALUES)]);
  }

  #visitUses(instr: number, operation: number): void {
    const { packed, candidates } = this;
    if (operation === Kind["slot.write"] && this.slots.has(packed.slotOf(instr))) {
      this.copies.set(instr, this.#weight);
      const value = packed.operandOf(instr, 0);
      if (candidates.has(value)) this.tested.add(value);
      return;
    }
    if (isNeedlessShortcut(packed, instr, candidates)) return;
    for (let place = 0; place < packed.useCount[instr]!; place++) this.#use(packed.operandOf(instr, place));
  }
}
