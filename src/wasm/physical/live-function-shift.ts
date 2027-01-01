// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Function indices of the live regime (`function-handles.ts`) once imports stand in front of the defined functions. */
import { walkInstructionDag } from "../model/instruction-walk.js";
import type { Instr } from "../model/instructions.js";
import { inLiveShiftRange } from "./function-handles.js";

/**
 * Moves every function an instruction list names, itself or nested, up by `added` where it is `first` or behind it, in
 * place. One shifter serves one insertion: a list (#1109) or an instruction (#1302) that several lists share moves once.
 */
export function liveFunctionShifter(first: number, added: number): (instrs: Instr[]) => void {
  // Weak: the lists of a stored body go again after each look at it.
  const shifted = new WeakSet<readonly Instr[]>();
  const shiftedInstrs = new WeakSet<Instr>();
  const shift = (instr: Instr): void => {
    if (!("funcIdx" in instr) || !inLiveShiftRange(instr.funcIdx, first) || shiftedInstrs.has(instr)) return;
    shiftedInstrs.add(instr);
    (instr as { funcIdx: number }).funcIdx += added;
  };
  return (instrs) => walkInstructionDag(instrs, shift, shifted);
}
