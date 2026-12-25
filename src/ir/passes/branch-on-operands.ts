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
  mapArray,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrForLoop,
  type IrInstrIf,
  type IrInstrIfStmt,
  type IrInstrWhileLoop,
  type IrLabelId,
  type IrValueId,
} from "../core/nodes.js";
import { forEachBodyInstruction } from "../core/node-questions.js";
import { irVal } from "../core/types.js";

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

const NOTHING = { result: null, resultType: null } as const;

export function branchOnOperands(fn: IrFunction): IrFunction {
  return fn.asyncPlan ? fn : new OperandBranches(fn).apply();
}

class OperandBranches {
  private readonly useCounts: Map<IrValueId, number>;
  private readonly constants = new Map<IrValueId, boolean>();
  private readonly effects = new Map<IrInstr, IrEffects>();
  private valueCount: number;
  private labelCount = 0;

  constructor(private readonly fn: IrFunction) {
    this.valueCount = fn.valueCount;
    this.useCounts = useCountsOf(fn);
    forEachBodyInstruction(fn, (instr) => {
      if (instr.kind === "const" && (instr.value.kind === "i32" || instr.value.kind === "bool"))
        this.constants.set(instr.result!, Boolean(instr.value.value));
      this.labelCount = Math.max(this.labelCount, 1 + (labelOf(instr) ?? -1));
    });
  }

  apply(): IrFunction {
    const blocks = mapArray(this.fn.blocks, (block) => {
      const instrs = this.rewrite(block.instrs);
      return instrs === block.instrs ? block : { ...block, instrs };
    });
    return blocks === this.fn.blocks ? this.fn : { ...this.fn, blocks, valueCount: this.valueCount };
  }

  private readonly rewrite = (buffer: readonly IrInstr[]): readonly IrInstr[] => {
    const out: IrInstr[] = [];
    for (const each of buffer) {
      const instr = mapNestedBuffers(each, this.rewrite);
      if (instr.kind === "if.stmt") this.branch(instr, out);
      else out.push(instr.kind === "while.loop" || instr.kind === "for.loop" ? this.withTestInBody(instr) : instr);
    }
    return out.length === buffer.length && out.every((instr, index) => instr === buffer[index]) ? buffer : out;
  };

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
    out.push({ kind: "labeled.block", label, body: [out.pop()!, ...shared], ...NOTHING });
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

const leave = (label: IrLabelId): IrInstr => ({ kind: "br.label", label, mode: "break", ...NOTHING });

function labelOf(instr: IrInstr): IrLabelId | undefined {
  if ("loopLabel" in instr) return instr.loopLabel;
  if (instr.kind === "switch") return instr.breakLabel;
  return instr.kind === "labeled.block" ? instr.label : undefined;
}
