// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { numberHit, returnHit } from "./return-numbers.js";
import type { IrFunction } from "../core/nodes.js";
import { BufferWriter } from "../packed/buffer-writer.js";
import { Kind } from "../packed/codes.js";
import { join, rewriteInstructions } from "../packed/edits.js";
import { Part } from "../packed/fixed-parts.js";
import { NUMBER_BOX } from "../packed/operations.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { onPacked, readingOf } from "../packed/reading.js";

/**
 * (#9044) Moves the box of a number into the arm of an `if` that has all its uses. An access `a[i]` takes `i` as a number
 * where `a` is an object with elements, and as a value only on its general path: the frequent path then makes no box.
 * A box reads nothing but its operand, so it can move, and no path makes more of them than before: one that both arms
 * use stays in front of them, and none enters a loop. An arm whose other side throws gets none: that saves nothing.
 */
export function sinkBoxedNumbers(fn: IrFunction): IrFunction {
  if (fn.asyncPlan) return fn;
  const packed = readingOf(fn);
  const order = packed.inOrder();
  const boxes: number[] = [];
  for (const row of order) if (packed.operationOf(row) === NUMBER_BOX) boxes.push(row);
  if (!boxes.length) return fn;
  const moves = new BoxPlaces(packed, order, boxes).moves();
  const hit = numberHit(packed);
  if (!moves.length && hit === NONE) return fn;
  return onPacked(fn, (body) => {
    // Place boxes before removing an arm. Its miss may itself receive a box.
    if (moves.length) sink(body, moves);
    if (hit !== NONE) returnHit(body, hit);
    return true;
  });
}

interface Move {
  readonly box: number;
  /** Where the arm stands in `firsts`. */
  readonly arm: number;
}

/** Each box goes to the front of its arm, behind those that came there before it. */
function sink(packed: PackedFunction, moves: readonly Move[]): void {
  const leaving = new Set(moves.map(({ box }) => box));
  rewriteInstructions(packed, (instr, out) => {
    if (!leaving.has(instr)) out.add(instr);
  });
  const arriving = new Map<number, BufferWriter>();
  for (const { box, arm } of moves) {
    let boxes = arriving.get(arm);
    if (!boxes) arriving.set(arm, (boxes = new BufferWriter(packed)));
    boxes.add(box);
  }
  for (const [arm, boxes] of arriving) packed.firsts[arm] = join(packed, boxes.first, packed.firsts[arm]!);
}

/**
 * The instruction lists of a function, each with a number, and the boxes with where they are made and used. The lists of
 * one loop have the same number: what its condition makes, its body can use.
 */
class BoxPlaces {
  // One row for each list.
  readonly #parent: number[] = [];
  readonly #depth: number[] = [];
  /** Where it stands in `firsts`, if it is the arm of an `if`, which runs at most once per run of the parent. */
  readonly #arm: number[] = [];
  /** Where the other arm of that `if` stands. */
  readonly #otherArm: number[] = [];
  /** The outermost list that arms alone lead up to. */
  readonly #region: number[] = [];

  // One row for each value; `NONE` where it is no box, or nothing is known yet.
  readonly #usesLeft: Int32Array;
  readonly #home: Int32Array;
  /** The deepest list that holds all uses so far. */
  readonly #target: Int32Array;

  constructor(
    private readonly packed: PackedFunction,
    order: Int32Array,
    private readonly boxes: readonly number[],
  ) {
    this.#usesLeft = new Int32Array(packed.valueRange).fill(NONE);
    this.#home = new Int32Array(packed.valueRange).fill(NONE);
    this.#target = new Int32Array(packed.valueRange).fill(NONE);
    for (const instr of boxes) this.#usesLeft[packed.result[instr]!] = 0;
    for (const instr of order) this.#countUses(packed.uses[instr]!, packed.useCount[instr]!);
    for (let block = 0; block < packed.blockCount; block++) {
      this.#countUses(packed.blockUses[block]!, packed.blockUseCount[block]!);
      this.#locate(packed.blockFirst[block]!, this.#addPlace(NONE));
    }
  }

  /** The boxes that move, in program order. */
  moves(): readonly Move[] {
    const moves: Move[] = [];
    for (const box of this.boxes) {
      const value = this.packed.result[box]!;
      const home = this.#home[value]!;
      const target = this.#sparing(this.#target[value]!, home);
      if (this.#usesLeft[value]! > 0 || target === NONE || target === home) continue;
      const arm = this.#arm[target]!;
      if (arm !== NONE) moves.push({ box, arm });
    }
    return moves;
  }

  #addPlace(parent: number, arm = NONE, otherArm = NONE): number {
    const place = this.#parent.length;
    this.#parent.push(parent);
    this.#depth.push(parent === NONE ? 0 : this.#depth[parent]! + 1);
    this.#arm.push(arm);
    this.#otherArm.push(otherArm);
    this.#region.push(arm === NONE ? place : this.#region[parent]!);
    return place;
  }

  #countUses(start: number, count: number): void {
    const { operands } = this.packed;
    for (let use = start; use < start + count; use++) {
      const value = operands[use]!;
      if (this.#usesLeft[value]! >= 0) this.#usesLeft[value]!++;
    }
  }

  /** Finds the home and the target of each box in the list from `first` on, at `place`. */
  #locate(first: number, place: number): void {
    const { packed } = this;
    for (let instr = first; instr !== NONE; instr = packed.next[instr]!) {
      const flags = packed.flagsOf(instr);
      const isBranch = (flags & Part.isBranch) !== 0;
      const usesHere = isBranch ? 1 : packed.useCount[instr]!;
      for (let at = 0; at < usesHere; at++) this.#recordUse(packed.operandOf(instr, at), place);
      const start = packed.buffers[instr]!;
      const count = packed.bufferCount[instr]!;
      const inLoop = isBranch || count === 0 ? NONE : this.#addPlace(place);
      for (let nested = 0; nested < count; nested++) {
        const inner = isBranch ? this.#addPlace(place, start + nested, start + 1 - nested) : inLoop;
        this.#locate(packed.firsts[start + nested]!, inner);
        // The value of an arm is read at its end.
        if (flags & Part.isIf) this.#recordUse(packed.operandOf(instr, 1 + nested), inner);
      }
      const result = packed.result[instr]!;
      if (result !== NONE && this.#usesLeft[result] !== NONE) this.#home[result] = place;
    }
  }

  /** Records a use at `place`. One in another block, or in one that stands before the box's, stays counted. */
  #recordUse(value: number, place: number): void {
    const home = this.#home[value]!;
    if (home === NONE || this.#common(home, place) !== home) return;
    this.#usesLeft[value]!--;
    let reached = place;
    while (this.#region[reached] !== this.#region[home]) reached = this.#parent[this.#region[reached]!]!;
    const target = this.#target[value]!;
    this.#target[value] = target === NONE ? reached : this.#common(target, reached);
  }

  /** The deepest place that holds both, or `NONE`. */
  #common(a: number, b: number): number {
    while (a !== b) {
      if (a !== NONE && (b === NONE || this.#depth[a]! >= this.#depth[b]!)) a = this.#parent[a]!;
      else b = this.#parent[b]!;
    }
    return a;
  }

  /** `target`, or the first place above it, up to `home`, that some run of `home` passes by without a throw. */
  #sparing(target: number, home: number): number {
    while (target !== home && target !== NONE && this.#arm[target] !== NONE) {
      if (!this.#throws(this.packed.firsts[this.#otherArm[target]!]!)) break;
      target = this.#parent[target]!;
    }
    return target;
  }

  #throws(first: number): boolean {
    const { packed } = this;
    for (let instr = first; instr !== NONE; instr = packed.next[instr]!)
      if (packed.operationOf(instr) === Kind.throw) return true;
    return false;
  }
}
