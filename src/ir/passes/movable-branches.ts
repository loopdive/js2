// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr } from "../core/nodes.js";
import type { BufferWriter } from "../packed/buffer-writer.js";
import { Part } from "../packed/fixed-parts.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { objectOf } from "../packed/unpack-function.js";
import { effectsConflict, effectsOf, isSideEffecting, writesSomething, type IrEffects } from "../analysis/effects.js";
import { useCountsIn } from "../analysis/function-uses.js";

/**
 * The `if`s that a pass can move to the one place where their value is used (#8965, #8997), while it writes buffers
 * anew.
 */
export class MovableBranches {
  /** How often each value was used at the start. */
  readonly useCounts: Uint32Array;
  /** The `if` that gives each value, or `NONE`. */
  readonly #branches: Int32Array;
  readonly #effects = new Map<IrInstr, IrEffects>();

  constructor(private readonly packed: PackedFunction) {
    this.useCounts = useCountsIn(packed);
    this.#branches = new Int32Array(packed.valueRange).fill(NONE);
    for (const instr of packed.inOrder())
      if (packed.flagsOf(instr) & Part.isIf) this.#branches[packed.result[instr]!] = instr;
  }

  /** `branch` is the `if` that gives its value now. */
  replace(branch: number): void {
    this.#branches[this.packed.result[branch]!] = branch;
  }

  /**
   * The `if` in `before` that gives `value` to its one user, where it can run behind all that follows it there, or `NONE`.
   * The last one runs in the same place, whatever it does. Another one must only read: it would not run any more where
   * what follows it jumps.
   */
  find(value: number, before: BufferWriter): number {
    const branch = this.useCounts[value] === 1 ? this.#branches[value]! : NONE;
    if (branch === NONE || branch === before.last) return branch;
    return before.holds(branch) && this.#canRunLater(branch) ? branch : NONE;
  }

  /** Whether nobody notices where `branch` does not run. */
  isNeedless(branch: number): boolean {
    return !isSideEffecting(objectOf(this.packed, branch), this.#effects);
  }

  #canRunLater(branch: number): boolean {
    const { next } = this.packed;
    const effects = this.#effectsOf(branch);
    if (effects.control || writesSomething(effects)) return false;
    for (let behind = next[branch]!; behind !== NONE; behind = next[behind]!)
      if (effectsConflict(effects, this.#effectsOf(behind))) return false;
    return true;
  }

  #effectsOf(instr: number): IrEffects {
    return effectsOf(objectOf(this.packed, instr), this.#effects);
  }
}
