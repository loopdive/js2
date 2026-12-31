// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { callEffectsIn, type ProgramCode } from "../analysis/program-effects.js";
import { closedOperation } from "../analysis/runtime-operations.js";
import { suspendsFunction } from "../core/node-questions.js";
import { mapArray, type IrFunction } from "../core/nodes.js";
import { recastInstruction } from "../packed/edits.js";
import { onPacked } from "../packed/reading.js";

/**
 * (#9857) Writes on each call what it does (`program-effects.ts`), so that the passes behind this one, which see one
 * function at a time, know it. They only make functions do less, so what a call says stays true. `functions` are all of
 * the program.
 */
export function describeCalls(functions: readonly IrFunction[], program: ProgramCode): readonly IrFunction[] {
  const effectsOf = callEffectsIn(functions, program);
  return mapArray(functions, (fn) => {
    if (suspendsFunction(fn)) return fn;
    // Keep the existing columns for union checks and the passes after them.
    // Recast just the calls so their effect flags change with the annotations.
    return onPacked(fn, (packed) => {
      let changed = false;
      packed.forEachInstruction((row) => {
        const call = packed.sources[row]!;
        if (call.kind !== "call" || closedOperation(call)) return;
        const effects = effectsOf(fn, call);
        if (!effects) return;
        recastInstruction(packed, row, { ...call, effects });
        changed = true;
      });
      return changed;
    });
  });
}
