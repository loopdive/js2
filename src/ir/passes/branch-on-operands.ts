// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Branches on the operands of a condition (#8997). `a && b` is the value `a ? b : a`, so `if (a && b)` tests `a`, makes
 * an i32 out of both arms and tests that again, and the engine does all of it. Here each operand gets a test that goes
 * straight to where it decides the condition. This pass is the last one: others read the condition of a loop.
 */
import { MovableBranches } from "../analysis/movable-branches.js";
import { isIrLoop } from "../analysis/slot-ssa.js";
import { isBranch } from "../core/node-questions.js";
import { asLabelId, type IrFunction, type IrInstrIf, type IrLabelId, type IrValueId } from "../core/nodes.js";
import { choiceInSlot, labeledBlock, leave, statementIf } from "../core/statements.js";
import { asVal, isNumberVal } from "../core/types.js";
import { BufferWriter, readInstruction } from "../packed/buffer-writer.js";
import { addAround, copyInstruction, join, recastInstruction, rewriteInstructions } from "../packed/edits.js";
import { Part } from "../packed/fixed-parts.js";
import { operation } from "../packed/operations.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { conditionBuffer } from "../packed/places.js";
import { onPacked } from "../packed/reading.js";
import { I32 } from "./new-values.js";

const IF_STATEMENT = operation("if.stmt");
const JUMP = operation("br.label");

export const branchOnOperands = (fn: IrFunction): IrFunction =>
  fn.asyncPlan ? fn : onPacked(fn, (packed) => new OperandBranches(packed).run());

/** The buffer that starts with `first`, or none, and the value it leaves. */
interface Arm {
  readonly first: number;
  readonly value: number;
}

/** A condition whose first operand decides it in one of two cases. */
interface Split {
  /** Computes the condition. */
  readonly branch: number;
  readonly operand: number;
  /** Where `operand` is this, the condition is `outcome`. */
  readonly decidesWhen: boolean;
  readonly outcome: boolean;
  readonly decided: Arm;
  /** Computes the condition where `operand` does not decide it. */
  readonly open: Arm;
}

class OperandBranches {
  readonly #constants = new Map<number, boolean>();
  readonly #branches: MovableBranches;
  /** 1 for each value that an `if` or a loop tests, and for what the arms give to one of them. */
  readonly #tested: Uint8Array;
  #labelCount = 0;
  #changed = false;

  constructor(private readonly packed: PackedFunction) {
    this.#branches = new MovableBranches(packed);
    this.#tested = testedValues(packed);
    for (const instr of packed.inOrder()) {
      this.#labelCount = Math.max(this.#labelCount, packed.parts.label.at[packed.part[instr]!]! + 1);
      const source = packed.sources[instr]!;
      if (source.kind === "const" && (source.value.kind === "i32" || source.value.kind === "bool"))
        this.#constants.set(packed.result[instr]!, Boolean(source.value.value));
    }
  }

  run(): boolean {
    rewriteInstructions(this.packed, (instr, out) => {
      if (this.packed.operationOf(instr) === IF_STATEMENT) this.#branch(instr, out);
      else if (this.#isSplitChoice(instr, out)) this.#branchIntoSlot(instr, out);
      else {
        if (this.packed.flagsOf(instr) & Part.startsWithCondition) this.#testInBody(instr);
        out.add(instr);
      }
    });
    return this.#changed;
  }

  /**
   * The condition of a loop becomes tests in front of its body that leave the loop. Not that of a `do` loop: it runs
   * behind the body, which can go on there from anywhere.
   */
  #testInBody(loop: number): void {
    const { packed } = this;
    const source = packed.sources[loop]!;
    if (!isIrLoop(source) || source.loopLabel === undefined) return;
    const test = packed.uses[loop]! + (source.inits?.length ?? 0);
    const condition = conditionBuffer(packed, loop);
    const body = new BufferWriter(packed, packed.firsts[condition]!);
    if (!this.#splitOf(packed.operands[test]!, body)) return;
    const exit = readInstruction(packed, leave(source.loopLabel));
    const statement = { ...statementIf(packed.operands[test] as IrValueId, []), site: source.site };
    this.#branch(addAround(packed, statement, NONE, exit), body);
    const always = packed.newValue();
    const value = { kind: "i32", value: 1 } as const;
    packed.firsts[condition + 1] = join(packed, body.first, packed.firsts[condition + 1]!);
    const constant = readInstruction(packed, { kind: "const", value, result: always as IrValueId, resultType: I32 });
    packed.firsts[condition] = constant;
    packed.operands[test] = always;
  }

  /** Whether `instr` chooses a number or a boolean by several operands. What something tests is a condition itself. */
  #isSplitChoice(instr: number, out: BufferWriter): boolean {
    const { packed } = this;
    if (!(packed.flagsOf(instr) & Part.isIf)) return false;
    const type = asVal(packed.sources[instr]!.resultType!);
    if (!type || !isNumberVal(type) || this.#tested[packed.result[instr]!]) return false;
    // The write of a slot cannot stand behind a jump.
    if (this.#endsInJump(instr, 0) || this.#endsInJump(instr, 1)) return false;
    return this.#splitOf(packed.operandOf(instr, 0), out) !== undefined;
  }

  #endsInJump(branch: number, arm: number): boolean {
    const last = this.packed.lastOf(this.packed.bufferOf(branch, arm));
    return last !== NONE && this.packed.operationOf(last) === JUMP;
  }

  /** The arms of `choice` leave its result in a slot, so that each can stand behind several tests (#9191). */
  #branchIntoSlot(choice: number, out: BufferWriter): void {
    const { packed } = this;
    const { slots = [] } = packed.fn;
    const source = packed.sources[choice] as IrInstrIf;
    const slotIndex = slots.length;
    const slot = { index: slotIndex, name: `choice${slotIndex}`, type: asVal(source.resultType!)! };
    packed.fn = { ...packed.fn, slots: [...slots, slot] };
    const { statement, read } = choiceInSlot(source, slotIndex);
    [statement.then, statement.else].forEach((objects, arm) => {
      const end = new BufferWriter(packed, packed.bufferOf(choice, arm));
      end.push(objects.at(-1)!);
      packed.firsts[packed.buffers[choice]! + arm] = end.first;
    });
    recastInstruction(packed, choice, statement);
    packed.result[choice] = NONE;
    packed.useCount[choice] = 1;
    this.#branch(choice, out);
    out.push(read);
  }

  /** Adds `statement` to `out`, which computes its condition, as one instruction. */
  #branch(statement: number, out: BufferWriter): void {
    const { packed } = this;
    const split = this.#splitOf(packed.operandOf(statement, 0), out);
    if (!split) {
      out.add(statement);
      return;
    }
    this.#changed = true;
    out.takeOut(split.branch);
    const { operand, outcome, decided } = split;
    if (decided.value === operand) this.#branches.useCounts[operand]!--;
    // Both arms can go on with `shared`, and only the open one with `own`.
    const shared = packed.bufferOf(statement, outcome ? 0 : 1);
    const own = packed.bufferOf(statement, outcome ? 1 : 0);
    if (this.#countJumps(shared) === this.#lengthOf(shared)) {
      this.#testBoth(statement, split, shared, own, out);
      return;
    }
    // Written once, `shared` runs behind both arms, and `own` jumps over it.
    const label = asLabelId(this.#labelCount++);
    const jumpsOver = this.#countJumps(own) > 0 ? own : join(packed, own, readInstruction(packed, leave(label)));
    this.#testBoth(statement, split, NONE, jumpsOver, out);
    this.#putInBlock(label, shared, out);
  }

  /** The last instruction of `out` and those from `first` on run in a block with `label`. */
  #putInBlock(label: IrLabelId, first: number, out: BufferWriter): void {
    const test = out.last;
    out.takeOut(test);
    out.add(addAround(this.packed, labeledBlock(label, []), join(this.packed, test, first)));
  }

  /** Tests the operand of `split` and, where that decides nothing, the rest of the condition. */
  #testBoth(statement: number, split: Split, shared: number, own: number, out: BufferWriter): void {
    const { packed } = this;
    const { operand, decidesWhen, outcome, decided, open } = split;
    const decidedArm = join(packed, decided.first, this.#copyJumps(shared));
    const openArm = new BufferWriter(packed, open.first);
    this.#branch(this.#testLike(statement, open.value, outcome, shared, own), openArm);
    this.#branch(this.#testLike(statement, operand, decidesWhen, decidedArm, openArm.first), out);
  }

  /** Another `statement` on `condition`, which leads to the buffer `one` where it is `when`, else to `other`. */
  #testLike(statement: number, condition: number, when: boolean, one: number, other: number): number {
    const { packed } = this;
    const test = packed.addInstruction(packed.part[statement]!, NONE, NONE, packed.sources[statement]!);
    packed.addOperand(condition);
    packed.useCount[test] = 1;
    const arms = packed.addBuffers(2);
    packed.bufferCount[test] = 2;
    packed.firsts[arms + (when ? 0 : 1)] = one;
    packed.firsts[arms + (when ? 1 : 0)] = other;
    return test;
  }

  #copyJumps(first: number): number {
    const { packed } = this;
    const out = new BufferWriter(packed);
    for (let jump = first; jump !== NONE; jump = packed.next[jump]!) out.add(copyInstruction(packed, jump, NONE));
    return out.first;
  }

  #countJumps(first: number): number {
    const { packed } = this;
    let count = 0;
    for (let instr = first; instr !== NONE; instr = packed.next[instr]!)
      if (packed.operationOf(instr) === JUMP) count++;
    return count;
  }

  #lengthOf(first: number): number {
    let length = 0;
    for (let instr = first; instr !== NONE; instr = this.packed.next[instr]!) length++;
    return length;
  }

  /** How `condition`, which `buffer` computes for one use behind it, follows from its first operand. */
  #splitOf(condition: number, buffer: BufferWriter): Split | undefined {
    const { packed } = this;
    const branch = this.#branches.find(condition, buffer);
    if (branch === NONE) return undefined;
    const [operand, thenValue, elseValue] = [0, 1, 2].map((place) => packed.operandOf(branch, place)) as [
      number,
      number,
      number,
    ];
    const whenTrue = thenValue === operand ? true : this.#constants.get(thenValue);
    const whenFalse = elseValue === operand ? false : this.#constants.get(elseValue);
    const outcome = whenFalse ?? whenTrue;
    if (outcome === undefined) return undefined;
    const onTrue = { first: packed.bufferOf(branch, 0), value: thenValue };
    const onFalse = { first: packed.bufferOf(branch, 1), value: elseValue };
    return whenFalse === undefined
      ? { branch, operand, decidesWhen: true, outcome, decided: onTrue, open: onFalse }
      : { branch, operand, decidesWhen: false, outcome, decided: onFalse, open: onTrue };
  }
}

function testedValues(packed: PackedFunction): Uint8Array {
  const tested = new Uint8Array(packed.valueRange);
  const branches = new Int32Array(packed.valueRange).fill(NONE);
  const pending: number[] = [];
  for (const instr of packed.inOrder()) {
    const source = packed.sources[instr]!;
    if (source.kind === "if") branches[source.result!] = instr;
    if (isBranch(source)) pending.push(source.cond);
    else if (isIrLoop(source)) pending.push(source.condValue);
  }
  while (pending.length > 0) {
    const value = pending.pop()!;
    if (tested[value]) continue;
    tested[value] = 1;
    const branch = branches[value]!;
    if (branch !== NONE) pending.push(packed.operandOf(branch, 1), packed.operandOf(branch, 2));
  }
  return tested;
}
