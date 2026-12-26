// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { callEffectsIn, type ProgramCode } from "../analysis/program-effects.js";
import { runtimeOperation } from "../analysis/runtime-operations.js";
import { suspendsFunction } from "../core/node-questions.js";
import { mapArray, mapNestedBuffers, type IrFunction, type IrInstr } from "../core/nodes.js";

/**
 * (#9857) Writes on each call what it does (`program-effects.ts`), so that the passes behind this one, which see one
 * function at a time, know it. They only make functions do less, so what a call says stays true. `functions` are all of
 * the program.
 */
export function describeCalls(functions: readonly IrFunction[], program: ProgramCode): readonly IrFunction[] {
  const effectsOf = callEffectsIn(functions, program);
  return mapArray(functions, (fn) => {
    if (suspendsFunction(fn)) return fn;
    const describe = (instr: IrInstr): IrInstr => {
      const nested = mapNestedBuffers(instr, (buffer) => mapArray(buffer, describe));
      const operation = runtimeOperation(nested);
      // An operation that runs no code of the program is known without it.
      if (nested.kind !== "call" || (operation && !operation.runs)) return nested;
      const effects = effectsOf(fn, nested);
      return effects ? { ...nested, effects } : nested;
    };
    const blocks = mapArray(fn.blocks, (block) => {
      const instrs = mapArray(block.instrs, describe);
      return instrs === block.instrs ? block : { ...block, instrs };
    });
    return blocks === fn.blocks ? fn : { ...fn, blocks };
  });
}
