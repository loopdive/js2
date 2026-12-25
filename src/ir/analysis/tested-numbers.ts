// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { calledIntrinsic, isLoop } from "../core/node-questions.js";
import {
  collectTerminatorUses,
  directUses,
  forEachNestedBuffer,
  type IrFunction,
  type IrInstr,
  type IrInstrIntrinsic,
  type IrValueId,
} from "../core/nodes.js";

/** A number test or an unbox. */
export const isNumberReader = (instr: IrInstr): instr is IrInstrIntrinsic =>
  instr.kind === "intrinsic" && !instr.provider && ["js.value.is_number", "js.number.unbox"].includes(instr.id);

/**
 * (#9114) Whether `instr` is the comparison of two small integers and `atHand` holds for both. It is only a shortcut:
 * with both numbers at hand it may miss and needs no box. With one of them, the test and the unbox of the other cost more.
 */
export const isNeedlessShortcut = (instr: IrInstr, atHand: (value: IrValueId) => boolean): boolean =>
  instr.kind === "intrinsic" &&
  !instr.provider &&
  instr.id === "js.value.try_i31_difference" &&
  instr.args.every(atHand);

export interface NumberTests {
  /** The candidates that a number test, an unbox or a copy reads. */
  readonly tested: ReadonlySet<IrValueId>;
  /** How often about each candidate would get a box, for a use where no test of it failed. */
  readonly boxes: ReadonlyMap<IrValueId, number>;
  /** How often about each copy runs. */
  readonly copies: ReadonlyMap<IrInstr, number>;
  /** The values that a condition tests, itself or as part of a conjunction. */
  readonly of: ReadonlyMap<IrValueId, readonly IrValueId[]>;
}

const ELEMENT_CALLS = ["js.object.typed-array-read-number", "js.object.typed-array-write-number"];

/**
 * (#9058) The key and the value of an access where its object turned out to have no typed array element there
 * (`dynamic-typed-element-sites.ts`). The general access that follows takes them boxed. An ordinary array's key is a
 * number there too and gets its box, which costs little next to that access. Where `typedElementOr` writes other
 * instructions than {@link note} knows, only this estimate is off: every use still gets the box it needs.
 */
class ElementMisses {
  /** By a number that an `if` makes of a tested value (`numberOrNaN`): that value. */
  readonly #numbersOf = new Map<IrValueId, readonly IrValueId[]>();
  /** By the result of an element call, and by each condition made of it: the values that take the general access. */
  readonly #misses = new Map<IrValueId, readonly IrValueId[]>();

  constructor(private readonly testsOf: ReadonlyMap<IrValueId, readonly IrValueId[]>) {}

  of(cond: IrValueId): readonly IrValueId[] {
    return this.#misses.get(cond) ?? [];
  }

  note(instr: IrInstr): void {
    if (instr.kind === "if") {
      const tests = this.testsOf.get(instr.cond) ?? [];
      const misses = this.of(instr.thenValue);
      this.#numbersOf.set(instr.result!, tests);
      if (misses.length > 0) this.#misses.set(instr.result!, [...misses, ...tests]);
    } else if (instr.kind === "call" && ELEMENT_CALLS.includes(calledIntrinsic(instr) ?? ""))
      this.#misses.set(instr.result!, this.#numbersOf.get(instr.args[1]!) ?? []);
    else if (instr.kind === "binary" && instr.op === "f64.eq" && instr.lhs === instr.rhs)
      this.#misses.set(instr.result!, this.of(instr.lhs));
  }
}

/** A loop counts as this many passes, an arm of an `if` as run this often, so that both arms together run once. */
const LOOP_WEIGHT = 8;
const ARM_WEIGHT = 0.5;

/**
 * (#9048) Which of `candidates` a number test, an unbox or an instruction that `isCopy` reads, and what the other uses
 * cost when a candidate has its number apart: one behind a failed test or a missed typed array element in the same
 * region hardly ever makes a box, any other makes one each time it runs, which the loops and arms around it tell (#9066).
 */
export function testedAsNumbers(
  fn: IrFunction,
  candidates: ReadonlySet<IrValueId>,
  isCopy: (instr: IrInstr) => boolean = () => false,
): NumberTests {
  const testsOf = new Map<IrValueId, readonly IrValueId[]>();
  const misses = new ElementMisses(testsOf);
  const tested = new Set<IrValueId>();
  const boxes = new Map<IrValueId, number>();
  const copies = new Map<IrInstr, number>();
  const failed: IrValueId[] = [];
  /** The block, loop or other region that arms alone lead up to, here and at each candidate. */
  let region: object = {};
  let weight = 1;
  const homes = new Map<IrValueId, object>();
  const use = (value: IrValueId) => {
    if (!candidates.has(value) || (failed.includes(value) && homes.get(value) === region)) return;
    boxes.set(value, (boxes.get(value) ?? 0) + weight);
  };
  const visitRegion = (ops: readonly IrInstr[]): void => {
    const outer = region;
    region = {};
    ops.forEach(visit);
    region = outer;
  };
  const visit = (instr: IrInstr): void => {
    const outside = weight;
    if (isNumberReader(instr)) {
      const value = instr.args[0]!;
      if (candidates.has(value)) tested.add(value);
      testsOf.set(instr.result!, [value]);
    } else if (instr.kind === "if" || instr.kind === "if.stmt") {
      weight *= ARM_WEIGHT;
      instr.then.forEach(visit);
      if (instr.kind === "if") use(instr.thenValue);
      const depth = failed.length;
      failed.push(...(testsOf.get(instr.cond) ?? []), ...misses.of(instr.cond));
      instr.else.forEach(visit);
      if (instr.kind === "if") use(instr.elseValue);
      failed.length = depth;
    } else {
      if (instr.kind === "binary" && instr.op === "i32.and")
        testsOf.set(instr.result!, [...(testsOf.get(instr.lhs) ?? []), ...(testsOf.get(instr.rhs) ?? [])]);
      const uses = directUses(instr);
      if (isCopy(instr)) {
        copies.set(instr, weight);
        uses.forEach((value) => candidates.has(value) && tested.add(value));
      } else if (!isNeedlessShortcut(instr, (value) => candidates.has(value))) uses.forEach(use);
      if (isLoop(instr)) weight *= LOOP_WEIGHT;
      forEachNestedBuffer(instr, visitRegion);
    }
    misses.note(instr);
    weight = outside;
    if (instr.result !== null && candidates.has(instr.result)) homes.set(instr.result, region);
  };
  for (const block of fn.blocks) {
    visitRegion(block.instrs);
    collectTerminatorUses(block).forEach(use);
  }
  return { tested, boxes, copies, of: testsOf };
}
