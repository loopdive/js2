// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Function indices of the live regime (`function-handles.ts`) once imports stand in front of the defined functions. */
import type { Instr } from "../model/instructions.js";
import { inLiveShiftRange } from "./function-handles.js";

/**
 * Moves every function an instruction list names, itself or nested, up by `added` where it is `first` or behind it, in
 * place. One shifter serves one insertion: a list (#1109) or an instruction (#1302) that several lists share moves once.
 */
export function liveFunctionShifter(first: number, added: number): (instrs: Instr[]) => void {
  const shifted = new Set<Instr[]>();
  const shiftedInstrs = new WeakSet<object>();
  // (#6480) A hot walk of the ordinary pipeline, where every late import repeats it over every body: indexed loops and
  // direct reads instead of iterators and `in`.
  return function shiftInstrs(instrs: Instr[]): void {
    if (shifted.has(instrs)) return;
    shifted.add(instrs);
    for (let i = 0; i < instrs.length; i++) {
      const instr = instrs[i]!;
      const a = instr as unknown as {
        funcIdx?: unknown;
        body?: unknown;
        then?: unknown;
        else?: unknown;
        catches?: { body?: unknown }[];
        catchAll?: unknown;
      };
      const funcIdx = a.funcIdx;
      if (typeof funcIdx === "number" && inLiveShiftRange(funcIdx, first) && !shiftedInstrs.has(instr)) {
        shiftedInstrs.add(instr);
        a.funcIdx = funcIdx + added;
      }
      if (Array.isArray(a.body)) shiftInstrs(a.body as Instr[]);
      if (Array.isArray(a.then)) shiftInstrs(a.then as Instr[]);
      if (Array.isArray(a.else)) shiftInstrs(a.else as Instr[]);
      if (Array.isArray(a.catches)) {
        for (const c of a.catches) {
          if (Array.isArray(c.body)) shiftInstrs(c.body as Instr[]);
        }
      }
      if (Array.isArray(a.catchAll)) shiftInstrs(a.catchAll as Instr[]);
    }
  };
}
