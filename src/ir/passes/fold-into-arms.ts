// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Computes an operator inside the arms of the `if` that gives it an operand (#8965), where the constant of one arm
 * decides it. An element of a typed array is NaN where the index is outside, so `a[i] > b` is
 * `(i in a ? a[i] : NaN) > b`, which becomes `i in a ? a[i] > b : false`: NaN is gone, and the element stays an i32.
 * Where `b` comes from such a branch too, that one moves into the arm and gets the operator in turn. An operator on the
 * answer of a folded one stays behind it, or a chain of sums would nest as deep as it is long.
 */
import { isSideEffecting, movableBranch, type IrEffects } from "../analysis/effects.js";
import { useCountsOf } from "../analysis/function-uses.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import {
  asValueId,
  directUses,
  mapArray,
  mapNestedBuffers,
  type IrConst,
  type IrFunction,
  type IrInstr,
  type IrInstrBinary,
  type IrInstrConst,
  type IrInstrIf,
  type IrInstrUnary,
  type IrValueId,
} from "../core/nodes.js";
import { foldOperator } from "../analysis/operator-results.js";
import { renameDirectOperands } from "./inline-small.js";

type Operator = IrInstrBinary | IrInstrUnary;

export function foldIntoArms(fn: IrFunction): IrFunction {
  return new ArmFolding(fn).apply();
}

class ArmFolding {
  private readonly defs: Map<IrValueId, IrInstr>;
  private readonly useCounts: ReadonlyMap<IrValueId, number>;
  private readonly effects = new Map<IrInstr, IrEffects>();
  private valueCount: number;

  constructor(private readonly fn: IrFunction) {
    this.defs = new Map(definitionsOf(fn));
    this.useCounts = useCountsOf(fn);
    this.valueCount = fn.valueCount;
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
      const folded = instr.kind === "binary" || instr.kind === "unary" ? this.foldOperand(instr, out) : undefined;
      out.push(folded ?? instr);
      if (folded) this.defs.set(folded.result!, folded);
    }
    return out.length === buffer.length && out.every((instr, index) => instr === buffer[index]) ? buffer : out;
  };

  /** Takes the branch that gives `operator` an operand out of `before` and answers the one that gives its result. */
  private foldOperand(operator: Operator, before: IrInstr[]): IrInstrIf | undefined {
    for (const operand of directUses(operator)) {
      const branch = this.branchOf(operand, before);
      if (!branch) continue;
      const thenConstant = this.foldedWith(operator, operand, branch.thenValue);
      const elseConstant = this.foldedWith(operator, operand, branch.elseValue);
      if (!thenConstant && !elseConstant) continue;
      // Only an arm without a constant answer needs the other operand.
      const others = thenConstant && elseConstant ? [] : this.otherBranches(operator, operand, before);
      for (const taken of [branch, ...others]) before.splice(before.lastIndexOf(taken), 1);
      const { result, resultType, site } = operator;
      const armWith = (instrs: readonly IrInstr[], value: IrValueId, constant: IrConst | null) => {
        const answer = { result: asValueId(this.valueCount++), resultType, site };
        if (constant) return this.armEnding(instrs, { kind: "const", value: constant, ...answer });
        const operands = new Map([[operand, value]]);
        return this.armEnding([...instrs, ...others], {
          ...renameDirectOperands(operator, operands),
          ...answer,
        } as Operator);
      };
      const [then, thenValue] = armWith(branch.then, branch.thenValue, thenConstant);
      const [otherwise, elseValue] = armWith(branch.else, branch.elseValue, elseConstant);
      return { ...branch, then, thenValue, else: otherwise, elseValue, result, resultType, site };
    }
    return undefined;
  }

  /** The branch in `before` that gives `operand` to its one user, if it can run right before that. */
  private branchOf(operand: IrValueId, before: readonly IrInstr[]): IrInstrIf | undefined {
    return this.useCounts.get(operand) === 1 ? movableBranch(operand, before, this.effects) : undefined;
  }

  /** The branches that give `operator` its other operands, if nobody notices where they do not run. */
  private otherBranches(operator: Operator, operand: IrValueId, before: readonly IrInstr[]): readonly IrInstrIf[] {
    return directUses(operator).flatMap((other) => {
      const branch = other === operand ? undefined : this.branchOf(other, before);
      return branch && !isSideEffecting(branch, this.effects) ? [branch] : [];
    });
  }

  /** What `operator` answers where `operand` is `value`, if that is a constant. */
  private foldedWith(operator: Operator, operand: IrValueId, value: IrValueId): IrConst | null {
    return foldOperator(operator, (each) => {
      const def = this.defs.get(each === operand ? value : each);
      return def?.kind === "const" ? def.value : undefined;
    });
  }

  private armEnding(instrs: readonly IrInstr[], answer: Operator | IrInstrConst): readonly [IrInstr[], IrValueId] {
    const arm = [...instrs];
    arm.push((answer.kind !== "const" && this.foldOperand(answer, arm)) || answer);
    this.defs.set(answer.result!, arm.at(-1)!);
    return [arm, answer.result!];
  }
}
