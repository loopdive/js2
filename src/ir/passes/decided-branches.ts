// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { AllocSiteRegistry } from "../alloc-registry.js";
import {
  flatMapArray,
  forEachInstrDeep,
  mapArray,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrInstrIf,
  type IrInstrIfStmt,
  type IrValueId,
} from "../core/nodes.js";
import { retireAllocsIn } from "./alloc-discipline.js";
import { renameInstrOperands, renameTerminatorOperands } from "./inline-small.js";

/** An `if` whose condition is a constant is the arm it takes (#8891). */
export function takeDecidedBranches(fn: IrFunction, registry?: AllocSiteRegistry): IrFunction {
  const truths = new Map<IrValueId, boolean>();
  for (const { instrs } of fn.blocks) {
    for (const instr of instrs) {
      forEachInstrDeep(instr, (nested) => {
        if (nested.kind === "const" && (nested.value.kind === "i32" || nested.value.kind === "bool"))
          truths.set(nested.result!, Boolean(nested.value.value));
      });
    }
  }
  const taken = new Map<IrValueId, IrValueId>();
  const rewrite = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    flatMapArray(buffer, (instr) => {
      const nested = mapNestedBuffers(instr, rewrite);
      const truth = nested.kind === "if" || nested.kind === "if.stmt" ? truths.get(nested.cond) : undefined;
      return truth === undefined ? nested : (armOf(nested as IrInstrIf | IrInstrIfStmt, truth) ?? nested);
    });
  /** The arm that `branch` always takes, unless it jumps away from what follows the branch. */
  const armOf = (branch: IrInstrIf | IrInstrIfStmt, truth: boolean): readonly IrInstr[] | undefined => {
    const [arm, other] = truth ? [branch.then, branch.else] : [branch.else, branch.then];
    const last = arm.at(-1);
    if (last && JUMPS.has(last.kind)) return undefined;
    for (const dropped of other) retireAllocsIn(dropped, registry);
    if (branch.kind === "if") {
      const value = truth ? branch.thenValue : branch.elseValue;
      taken.set(branch.result!, taken.get(value) ?? value);
    }
    return arm;
  };
  const blocks = mapArray(fn.blocks, (block) => {
    const instrs = rewrite(block.instrs);
    return instrs === block.instrs ? block : { ...block, instrs };
  });
  if (blocks === fn.blocks) return fn;
  return {
    ...fn,
    blocks: blocks.map((block) => ({
      ...block,
      instrs: block.instrs.map((instr) => renameInstrOperands(instr, taken)),
      terminator: renameTerminatorOperands(block.terminator, taken),
    })),
  };
}

const JUMPS: ReadonlySet<IrInstr["kind"]> = new Set(["br.label", "early.return", "throw"]);
