// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10685) The tests in a nest of loops whether an array has an element, where one check in front answers all of them:
 *
 *     for (let y = 1; y < h; y++) for (let x = 0; x < w; x++) if (y * w + x < out.length) out[y * w + x] = …;
 *
 * They hold if `(h - 1) * w + w - 1` is below the length and nothing on the way to an index wraps around.
 */
import { forEachInstrDeep, forEachNestedBuffer, type IrInstr, type IrType, type IrValueId } from "../core/nodes.js";
import type { SlotFacts } from "./affine-index.js";
import { isAccess, isStore, onlyStoresElements } from "./divisible-loop.js";
import { addPolynomials, constantPolynomial } from "./integer-polynomial.js";
import { type EntryConditions, type LoopArray, LoopConditions } from "./loop-conditions.js";
import { LoopConstants } from "./loop-constants.js";
import type { Counters } from "./loop-forms.js";
import { loopRangeOf } from "./loop-range.js";
import type { NumberFunctions } from "./number-functions.js";
import { type IrLoop, isIrLoop } from "./slot-ssa.js";

/** If the conditions hold, so do all `tests` in each pass, and arrays that are not the same value are different ones. */
export interface ElementTests extends EntryConditions {
  readonly constants: LoopConstants;
  /** The values of the tests. */
  readonly tests: ReadonlySet<IrValueId>;
  /** The loops whose bounds are part of the conditions. */
  readonly loops: ReadonlySet<IrLoop>;
}

/** The tests of `loop`, which stores numbers and does nothing else, if a check can answer all of them. */
export function elementTestsOf(
  loop: IrLoop,
  facts: SlotFacts,
  types: ReadonlyMap<IrValueId, IrType>,
  costOfCall: NumberFunctions,
): ElementTests | undefined {
  const range = loopRangeOf(loop, facts);
  if (!range || !onlyStoresElements(loop, costOfCall)) return undefined;
  const constants = new LoopConstants(loop, facts, types, costOfCall);
  const conditions = new LoopConditions(constants, facts, types);
  const outer = conditions.enterOuter(range);
  if (!outer) return undefined;
  const search = new TestSearch(loop, conditions);
  search.visit(loop.body, new Map([[range.header, outer.counter]]));
  if (search.tests.size === 0 || !conditions.canHold) return undefined;
  keepArraysApart(loop, conditions);
  const { tests, loops } = search;
  return conditions.canHold ? { ...conditions.answer(), constants, tests, loops } : undefined;
}

class TestSearch {
  readonly tests = new Set<IrValueId>();
  readonly loops: Set<IrLoop>;
  private readonly indexes = new Set<IrValueId>();

  constructor(
    outer: IrLoop,
    private readonly conditions: LoopConditions,
  ) {
    this.loops = new Set([outer]);
    forEachInstrDeep(outer, (instr) => {
      if (isAccess(instr)) this.indexes.add(instr.index);
    });
  }

  /** What only some passes get to has to be behind a test that holds. Any other test there may well fail in the others. */
  visit(buffer: readonly IrInstr[], counters: Counters): void {
    for (const instr of buffer) {
      if (this.isTest(instr)) this.take(instr, counters);
      else if (isIrLoop(instr)) this.visitLoop(instr, counters);
      else if ((instr.kind === "if" || instr.kind === "if.stmt") && this.tests.has(instr.cond))
        this.visit(instr.then, counters);
      else forEachNestedBuffer(instr, (nested) => this.refuseTests(nested));
    }
  }

  private visitLoop(loop: IrLoop, counters: Counters): void {
    const inner = this.conditions.enterInner(loop, counters);
    this.refuseTests(loop.cond);
    if (loop.kind === "for.loop") this.refuseTests(loop.update);
    if (inner.counted) {
      this.loops.add(loop);
      this.visit(loop.body, inner.counters);
    } else this.refuseTests(loop.body);
  }

  private take(test: Extract<IrInstr, { kind: "binary" }>, counters: Counters): void {
    const { forms } = this.conditions;
    const index = forms.of(test.lhs, counters);
    const length = forms.of(test.rhs, counters);
    if (!index || !length) {
      this.conditions.neverHold();
      return;
    }
    this.conditions.mustFit(index, length);
    this.conditions.mustBePositive(addPolynomials(forms.extreme(index.value, "least"), constantPolynomial(1)));
    this.conditions.mustBeBelow(index.value, length.value);
    this.tests.add(test.result!);
  }

  private refuseTests(buffer: readonly IrInstr[]): void {
    for (const instr of buffer)
      forEachInstrDeep(instr, (nested) => {
        if (this.isTest(nested)) this.conditions.neverHold();
      });
  }

  /** An index against what is a length if it holds. Seen without a sign, a negative index is greater than all lengths. */
  private isTest(instr: IrInstr): instr is Extract<IrInstr, { kind: "binary" }> {
    return instr.kind === "binary" && instr.op === "i32.lt_u" && this.indexes.has(instr.lhs);
  }
}

/** No array that the loop stores into is another one that it touches. */
function keepArraysApart(loop: IrLoop, conditions: LoopConditions): void {
  const stored = new Set<LoopArray | undefined>();
  const touched = new Set<LoopArray | undefined>();
  forEachInstrDeep(loop, (instr) => {
    if (!isAccess(instr)) return;
    const array = conditions.arrayAt(instr);
    touched.add(array);
    if (isStore(instr)) stored.add(array);
  });
  for (const store of stored) for (const other of touched) conditions.areOne(store, other);
}
