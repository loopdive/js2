// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Repeats a comparison in front of every branch on it (#9139). A processor branches on the flags that a comparison sets.
 * One that value numbering shares between branches is a number in a register instead, which each of them tests again.
 * This pass runs behind all others, or value numbering would share the copies. A test of an index, which answers an i32
 * instead of a boolean, stays shared: repeated ones made programs larger and none faster.
 */
import { useCountsOf } from "../analysis/function-uses.js";
import { isIrLoop } from "../analysis/slot-ssa.js";
import { directUses, forEachInstrDeep, type IrFunction, type IrInstr, type IrValueId } from "../core/nodes.js";
import { isBranch, isComparison } from "../core/node-questions.js";
import { irTypeIsBoolean } from "../core/types.js";
import { renameDirectOperands } from "./inline-small.js";
import { NewValues } from "./new-values.js";
import { rewriteBlocks } from "../core/rewriting.js";

export function repeatComparisons(fn: IrFunction): IrFunction {
  if (fn.asyncPlan) return fn;
  const comparisons = new Map<IrValueId, IrInstr>();
  const askers = new Map<IrValueId, number>();
  const loopTests = new Set<IrValueId>();
  const otherUses = useCountsOf(fn);
  const ask = (asker: IrInstr, value: IrValueId): void => {
    askers.set(value, (askers.get(value) ?? 0) + 1);
    // `a || b` is `a ? a : b`, one asker with two uses.
    otherUses.set(value, otherUses.get(value)! - directUses(asker).filter((use) => use === value).length);
  };
  const visit = (instr: IrInstr): void => {
    if (isComparison(instr) && irTypeIsBoolean(instr.resultType!)) comparisons.set(instr.result!, instr);
    if (isBranch(instr)) ask(instr, instr.cond);
    if (!isIrLoop(instr)) return;
    ask(instr, instr.condValue);
    loopTests.add(instr.condValue);
  };
  for (const { instrs } of fn.blocks) for (const instr of instrs) forEachInstrDeep(instr, visit);
  // Whoever uses the answer for something else needs it in a register, where a branch can test it as well.
  const isRepeated = (value: IrValueId): boolean =>
    comparisons.has(value) && askers.get(value)! > 1 && otherUses.get(value) === 0;
  const values = new NewValues(fn.valueCount);
  const blocks = rewriteBlocks(fn, (instr, out) => {
    if (isBranch(instr) && isRepeated(instr.cond)) {
      const result = values.next();
      const copy = new Map([[instr.cond, result]]);
      out.push({ ...comparisons.get(instr.cond)!, result }, renameDirectOperands(instr, copy));
    } else if (loopTests.has(instr.result!) || !isRepeated(instr.result!)) {
      out.push(instr);
    }
  });
  return blocks === fn.blocks ? fn : { ...fn, blocks, valueCount: values.valueCount };
}
