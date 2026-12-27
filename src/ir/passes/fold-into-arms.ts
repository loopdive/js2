// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Computes an operator inside the arms of the `if` that gives it an operand (#8965), where the constant of one arm
 * decides it. An element of a typed array is NaN where the index is outside, so `a[i] > b` is
 * `(i in a ? a[i] : NaN) > b`, which becomes `i in a ? a[i] > b : false`: NaN is gone, and the element stays an i32.
 * Where `b` comes from such a branch too, that one moves into the arm and gets the operator in turn. An operator on the
 * answer of a folded one stays behind it, or a chain of sums would nest as deep as it is long.
 */
import { MovableBranches } from "../analysis/movable-branches.js";
import { foldOperator } from "../analysis/operator-results.js";
import type { IrConst, IrFunction, IrInstr, IrInstrBinary, IrInstrUnary, IrValueId } from "../core/nodes.js";
import { BufferWriter } from "../packed/buffer-writer.js";
import { copyInstruction, recastInstruction, rewriteInstructions } from "../packed/edits.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { onPacked } from "../packed/reading.js";
import { objectOf } from "../packed/unpack-function.js";

type Operator = IrInstrBinary | IrInstrUnary;

export const foldIntoArms = (fn: IrFunction): IrFunction => onPacked(fn, (packed) => new ArmFolding(packed).run());

class ArmFolding {
  readonly #constants = new Map<number, IrConst>();
  readonly #branches: MovableBranches;
  #changed = false;

  constructor(private readonly packed: PackedFunction) {
    this.#branches = new MovableBranches(packed);
    for (const instr of packed.inOrder()) {
      const source = packed.sources[instr]!;
      if (source.kind === "const") this.#constants.set(packed.result[instr]!, source.value);
    }
  }

  run(): boolean {
    rewriteInstructions(this.packed, (instr, out) => {
      const { kind } = this.packed.sources[instr]!;
      const folded = kind === "binary" || kind === "unary" ? this.#foldOperand(instr, out) : NONE;
      out.add(folded === NONE ? instr : folded);
    });
    return this.#changed;
  }

  /**
   * Takes the branch that gives `operator` an operand out of `before` and answers it, as the one that gives the result
   * from now on, or `NONE`.
   */
  #foldOperand(operator: number, before: BufferWriter): number {
    const { packed } = this;
    for (let place = 0; place < packed.useCount[operator]!; place++) {
      const operand = packed.operandOf(operator, place);
      const branch = this.#branches.find(operand, before);
      if (branch === NONE) continue;
      const constants = [1, 2].map((arm) => this.#foldedWith(operator, operand, packed.operandOf(branch, arm)));
      if (!constants[0] && !constants[1]) continue;
      // Only an arm without a constant answer needs the other operand.
      const others = constants[0] && constants[1] ? [] : this.#otherBranches(operator, operand, before);
      before.takeOut(branch);
      for (const other of others) before.takeOut(other);
      for (const arm of [0, 1]) this.#foldArm(operator, place, branch, arm, constants[arm]!, others);
      const { resultType, site } = packed.sources[operator]!;
      recastInstruction(packed, branch, { ...packed.sources[branch]!, resultType, site } as IrInstr);
      packed.result[branch] = packed.result[operator]!;
      this.#branches.replace(branch);
      this.#changed = true;
      return branch;
    }
    return NONE;
  }

  /** `branch` answers at the end of its `arm` what `operator` does with the value of the arm in its operand at `place`. */
  #foldArm(
    operator: number,
    place: number,
    branch: number,
    arm: number,
    constant: IrConst | null,
    others: readonly number[],
  ): void {
    const { packed } = this;
    const out = new BufferWriter(packed, packed.bufferOf(branch, arm));
    const answer = packed.newValue();
    if (constant) {
      const { resultType, site } = packed.sources[operator]!;
      const result = answer as IrValueId;
      out.push({ kind: "const", value: constant, result, resultType, site });
      this.#constants.set(answer, constant);
    } else {
      for (const other of others) out.add(other);
      const inner = copyInstruction(packed, operator, answer);
      packed.operands[packed.uses[inner]! + place] = packed.operandOf(branch, 1 + arm);
      const folded = this.#foldOperand(inner, out);
      out.add(folded === NONE ? inner : folded);
    }
    packed.operands[packed.uses[branch]! + 1 + arm] = answer;
    packed.firsts[packed.buffers[branch]! + arm] = out.first;
  }

  /** The branches that give `operator` its other operands, if nobody notices where they do not run. */
  #otherBranches(operator: number, operand: number, before: BufferWriter): readonly number[] {
    const { packed } = this;
    const others: number[] = [];
    for (let place = 0; place < packed.useCount[operator]!; place++) {
      const other = packed.operandOf(operator, place);
      const branch = other === operand ? NONE : this.#branches.find(other, before);
      if (branch !== NONE && this.#branches.isNeedless(branch)) others.push(branch);
    }
    return others;
  }

  /** What `operator` answers where `operand` is `value`, if that is a constant. */
  #foldedWith(operator: number, operand: number, value: number): IrConst | null {
    return foldOperator(objectOf(this.packed, operator) as Operator, (each) =>
      this.#constants.get(each === operand ? value : each),
    );
  }
}
