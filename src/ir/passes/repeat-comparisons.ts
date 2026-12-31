// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Repeats a comparison in front of every branch on it (#9139). A processor branches on the flags that a comparison sets.
 * One that value numbering shares between branches is a number in a register instead, which each of them tests again.
 * This pass runs behind all others, or value numbering would share the copies. A test of an index, which answers an i32
 * instead of a boolean, stays shared: repeated ones made programs larger and none faster.
 */
import { useCountsIn } from "../analysis/function-uses.js";
import { isIrLoop } from "../analysis/slot-ssa.js";
import type { IrFunction } from "../core/nodes.js";
import type { BufferWriter } from "../packed/buffer-writer.js";
import { copyInstruction, renameOperands, rewriteInstructions } from "../packed/edits.js";
import { Part } from "../packed/fixed-parts.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { onPacked } from "../packed/reading.js";

export const repeatComparisons = (fn: IrFunction): IrFunction =>
  fn.asyncPlan ? fn : onPacked(fn, (packed) => new RepeatedComparisons(packed).run());

const COMPARISON = Part.isComparison | Part.isBoolean;

class RepeatedComparisons {
  /** The comparison that answers each value. */
  readonly #comparisons: Int32Array;
  /** How many branches and loops ask for each value, and how often it is used beside that. */
  readonly #askers: Uint32Array;
  readonly #otherUses: Uint32Array;
  readonly #isLoopTest: Uint8Array;

  constructor(private readonly packed: PackedFunction) {
    this.#comparisons = new Int32Array(packed.valueRange).fill(NONE);
    this.#askers = new Uint32Array(packed.valueRange);
    this.#otherUses = useCountsIn(packed);
    this.#isLoopTest = new Uint8Array(packed.valueRange);
  }

  /** Whether any comparison is repeated. */
  run(): boolean {
    const { packed } = this;
    packed.forEachInstruction((instr) => this.#visit(instr));
    if (!this.#comparisons.some((_, value) => this.#isRepeated(value))) return false;
    rewriteInstructions(packed, (instr, out) => this.#rewrite(instr, out));
    return true;
  }

  #visit(instr: number): void {
    const { packed } = this;
    const flags = packed.flagsOf(instr);
    if ((flags & COMPARISON) === COMPARISON) this.#comparisons[packed.result[instr]!] = instr;
    if (flags & Part.isBranch) this.#ask(instr, this.#conditionOf(instr));
    if (!(flags & Part.isLoop)) return;
    const loop = packed.sources[instr]!;
    if (!isIrLoop(loop)) return;
    const test = packed.operands[packed.uses[instr]! + (loop.inits?.length ?? 0)]!;
    this.#ask(instr, test);
    this.#isLoopTest[test] = 1;
  }

  #conditionOf(branch: number): number {
    return this.packed.operands[this.packed.uses[branch]!]!;
  }

  /** `a || b` is `a ? a : b`, one asker with two uses. */
  #ask(asker: number, value: number): void {
    this.#askers[value]!++;
    this.packed.forEachOperand(asker, (use) => {
      if (use === value) this.#otherUses[value]!--;
    });
  }

  /** Whoever uses the answer for something else needs it in a register, where a branch can test it as well. */
  #isRepeated(value: number): boolean {
    return this.#comparisons[value] !== NONE && this.#askers[value]! > 1 && this.#otherUses[value] === 0;
  }

  #rewrite(instr: number, out: BufferWriter): void {
    const { packed } = this;
    const result = packed.result[instr]!;
    if (packed.flagsOf(instr) & Part.isBranch) this.#repeatFor(instr, out);
    if (result === NONE || this.#isLoopTest[result] || !this.#isRepeated(result)) out.add(instr);
  }

  #repeatFor(branch: number, out: BufferWriter): void {
    const { packed } = this;
    const condition = this.#conditionOf(branch);
    if (!this.#isRepeated(condition)) return;
    const copy = packed.newValue();
    out.add(copyInstruction(packed, this.#comparisons[condition]!, copy));
    renameOperands(packed, packed.uses[branch]!, packed.useCount[branch]!, new Map([[condition, copy]]));
  }
}
