// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Branches on the operands of a condition (#8997). `a && b` is the value `a ? b : a`, so `if (a && b)` tests `a`, makes
 * an i32 out of both arms and tests that again, and the engine does all of it. Here each operand gets a test that goes
 * straight to where it decides the condition. This pass is the last one: others read the condition of a loop.
 */
import { movableBranch, type IrEffects } from "../analysis/effects.js";
import { useCountsOf } from "../analysis/function-uses.js";
import {
  asLabelId,
  asValueId,
  type IrFunction,
  type IrInstr,
  type IrInstrForLoop,
  type IrInstrIf,
  type IrInstrIfStmt,
  type IrInstrWhileLoop,
  type IrLabelId,
  type IrSlotDef,
  type IrValueId,
} from "../core/nodes.js";
import { labelRangeOf } from "../core/labels.js";
import { endsInLabeledExit, forEachBodyInstruction } from "../core/node-questions.js";
import { NOTHING, choiceInSlot, labeledBlock, leave } from "../core/statements.js";
import { asVal, irVal, isNumberVal } from "../core/types.js";
import { rewriteBlocks } from "./rewriting.js";

const I32 = irVal({ kind: "i32" });

type Loop = IrInstrForLoop | IrInstrWhileLoop;

interface Arm {
  readonly instrs: readonly IrInstr[];
  readonly value: IrValueId;
}

/** A condition whose first operand decides it in one of two cases. */
interface Split {
  /** Computes the condition. */
  readonly branch: IrInstrIf;
  readonly operand: IrValueId;
  /** Where `operand` is this, the condition is `outcome`. */
  readonly decidesWhen: boolean;
  readonly outcome: boolean;
  readonly decided: Arm;
  /** Computes the condition where `operand` does not decide it. */
  readonly open: Arm;
}

export function branchOnOperands(fn: IrFunction): IrFunction {
  return fn.asyncPlan ? fn : new OperandBranches(fn).apply();
}

class OperandBranches {
  private readonly useCounts: ReturnType<typeof useCountsOf>;
  private readonly constants = new Map<IrValueId, boolean>();
  /** The values that an `if` or a loop tests, and what the arms give to one of them. */
  private readonly tested = new Set<IrValueId>();
  private readonly effects = new Map<IrInstr, IrEffects>();
  private readonly slots: IrSlotDef[];
  private valueCount: number;
  private labelCount: number;

  constructor(private readonly fn: IrFunction) {
    this.valueCount = fn.valueCount;
    this.labelCount = labelRangeOf(fn);
    this.useCounts = useCountsOf(fn);
    this.slots = [...(fn.slots ?? [])];
    const arms = new Map<IrValueId, readonly IrValueId[]>();
    forEachBodyInstruction(fn, (instr) => {
      if (instr.kind === "if") arms.set(instr.result!, [instr.thenValue, instr.elseValue]);
      if (instr.kind === "const" && (instr.value.kind === "i32" || instr.value.kind === "bool"))
        this.constants.set(instr.result!, Boolean(instr.value.value));
      else if (instr.kind === "if" || instr.kind === "if.stmt") this.tested.add(instr.cond);
      else if (instr.kind === "while.loop" || instr.kind === "for.loop") this.tested.add(instr.condValue);
    });
    // Visits what it adds, too.
    for (const value of this.tested) for (const arm of arms.get(value) ?? []) this.tested.add(arm);
  }

  apply(): IrFunction {
    const blocks = rewriteBlocks(this.fn, (instr, out) => {
      if (instr.kind === "if.stmt") this.branch(instr, out);
      else if (instr.kind === "if" && this.isSplitChoice(instr, out)) this.branchIntoSlot(instr, out);
      else out.push(instr.kind === "while.loop" || instr.kind === "for.loop" ? this.withTestInBody(instr) : instr);
    });
    return blocks === this.fn.blocks ? this.fn : { ...this.fn, blocks, slots: this.slots, valueCount: this.valueCount };
  }

  /** The condition of a loop becomes tests in front of its body that leave the loop. */
  private withTestInBody(loop: Loop): Loop {
    // The condition of a `do` loop runs behind the body, which can go on there from anywhere.
    const isPostTest = loop.kind === "while.loop" && loop.postCond;
    if (isPostTest || loop.loopLabel === undefined || !this.splitOf(loop.condValue, loop.cond)) return loop;
    const { condValue: cond, loopLabel, site } = loop;
    const body = [...loop.cond];
    this.branch({ kind: "if.stmt", cond, then: [], else: [leave(loopLabel)], ...NOTHING, site }, body);
    const condValue = asValueId(this.valueCount++);
    const always: IrInstr = { kind: "const", value: { kind: "i32", value: 1 }, result: condValue, resultType: I32 };
    return { ...loop, cond: [always], condValue, body: [...body, ...loop.body] };
  }

  /** Whether `choice` is a number or a boolean behind several operands. What something tests is a condition itself. */
  private isSplitChoice(choice: IrInstrIf, out: readonly IrInstr[]): boolean {
    const type = asVal(choice.resultType!);
    if (!type || !isNumberVal(type) || this.tested.has(choice.result!) || endsInLabeledExit(choice)) return false;
    return this.splitOf(choice.cond, out) !== undefined;
  }

  /** The arms of `choice` leave its result in a slot, so that each can stand behind several tests (#9191). */
  private branchIntoSlot(choice: IrInstrIf, out: IrInstr[]): void {
    const slotIndex = this.slots.length;
    this.slots.push({ index: slotIndex, name: `choice${slotIndex}`, type: asVal(choice.resultType!)! });
    const { statement, read } = choiceInSlot(choice, slotIndex);
    this.branch(statement, out);
    out.push(read);
  }

  /** Adds `statement` to `out`, which computes its condition, as one instruction. */
  private branch(statement: IrInstrIfStmt, out: IrInstr[]): void {
    const split = this.splitOf(statement.cond, out);
    if (!split) {
      out.push(statement);
      return;
    }
    out.splice(out.lastIndexOf(split.branch), 1);
    const { operand, decidesWhen, outcome, decided, open } = split;
    if (decided.value === operand) this.useCounts.set(operand, this.useCounts.get(operand)! - 1);
    // Both arms can go on with `shared`, and only the open one with `own`.
    const [shared, own] = outcome ? [statement.then, statement.else] : [statement.else, statement.then];
    const testBoth = (whenShared: readonly IrInstr[], whenOwn: readonly IrInstr[]): void => {
      const openArm = [...open.instrs];
      this.branch({ ...statement, cond: open.value, ...armsOf(outcome, whenShared, whenOwn) }, openArm);
      const decidedArm = [...decided.instrs, ...whenShared];
      this.branch({ ...statement, cond: operand, ...armsOf(decidesWhen, decidedArm, openArm) }, out);
    };
    if (shared.every(isJump)) {
      testBoth(shared, own);
      return;
    }
    // Written once, `shared` runs behind both arms, and `own` jumps over it.
    const label = asLabelId(this.labelCount++);
    testBoth([], own.some(isJump) ? own : [...own, leave(label)]);
    out.push(labeledBlock(label, [out.pop()!, ...shared]));
  }

  /** How `condition`, which `buffer` computes for one use behind it, follows from its first operand. */
  private splitOf(condition: IrValueId, buffer: readonly IrInstr[]): Split | undefined {
    const branch = this.useCounts.get(condition) === 1 ? movableBranch(condition, buffer, this.effects) : undefined;
    if (!branch) return undefined;
    const { cond: operand, thenValue, elseValue } = branch;
    const whenTrue = thenValue === operand ? true : this.constants.get(thenValue);
    const whenFalse = elseValue === operand ? false : this.constants.get(elseValue);
    const outcome = whenFalse ?? whenTrue;
    if (outcome === undefined) return undefined;
    const [onTrue, onFalse] = [
      { instrs: branch.then, value: thenValue },
      { instrs: branch.else, value: elseValue },
    ];
    return whenFalse === undefined
      ? { branch, operand, decidesWhen: true, outcome, decided: onTrue, open: onFalse }
      : { branch, operand, decidesWhen: false, outcome, decided: onFalse, open: onTrue };
  }
}

const armsOf = (isThen: boolean, one: readonly IrInstr[], other: readonly IrInstr[]) =>
  isThen ? { then: one, else: other } : { then: other, else: one };

const isJump = ({ kind }: IrInstr): boolean => kind === "br.label";
