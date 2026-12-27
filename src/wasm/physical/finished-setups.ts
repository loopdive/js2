// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9414) The runtime sets up each part of the realm when a program first needs it, and every later use asks whether that
// has happened. A program whose top-level code ran while compiling has done many of these setups already.

import type { LoweredInstr } from "../model/neutral-instructions.js";
import { walkInstructionDag } from "../model/instruction-walk.js";
import type { WasmFunction } from "../model/module-records.js";
import type { PhysicalModuleStorage } from "./module-reservations.js";

/**
 * `module` without the code of setups that are done. A setup keeps its progress in a global, tests that first and
 * returns when it is done. If nothing else writes the global, it does so forever.
 * `globalValue` gives the value of a global, an i32 as a number.
 */
export function withoutFinishedSetups<M extends PhysicalModuleStorage<LoweredInstr>>(
  module: M,
  globalValue: (global: number) => unknown,
): M {
  const written = new Set(module.exports.flatMap(({ desc }) => (desc.kind === "global" ? [desc.index] : [])));
  const isWritten = (globals: ReadonlySet<number>): boolean => [...globals].some((global) => written.has(global));
  const finished = new Map<WasmFunction<LoweredInstr>, ReadonlySet<number>>();
  const others: WasmFunction<LoweredInstr>[] = [];
  for (const fn of module.functions) {
    const tested = testedUntilReturn(fn.body, globalValue);
    if (tested && !isWritten(tested)) finished.set(fn, tested);
    else others.push(fn);
  }
  // What a function that stays stores can keep others, whose stores then count, too.
  for (const { body } of others) {
    walkInstructionDag(body, (instr) => void (instr.op === "global.set" && written.add(instr.index)));
    for (const [fn, tested] of finished)
      if (isWritten(tested)) {
        finished.delete(fn);
        others.push(fn);
      }
  }
  const functions = module.functions.map((fn) => (finished.has(fn) ? { ...fn, locals: [], body: [] } : fn));
  return { ...module, functions };
}

/** The globals that a function without results tests until it returns, or nothing when it does more than that. */
function testedUntilReturn(
  body: readonly LoweredInstr[],
  globalValue: (global: number) => unknown,
): ReadonlySet<number> | undefined {
  const tested = new Set<number>();
  const stack: number[] = [];
  const run = (code: readonly LoweredInstr[]): "returned" | "went on" | "did more" => {
    for (const instr of code) {
      if (instr.op === "global.get") {
        const value = globalValue(instr.index);
        if (typeof value !== "number") return "did more";
        tested.add(instr.index);
        stack.push(value);
      } else if (instr.op === "i32.const") stack.push(instr.value);
      else if (instr.op === "i32.eq") {
        const right = stack.pop();
        stack.push(Number(stack.pop() === right));
      } else if (instr.op === "if") {
        const end = run((stack.pop() ? instr.then : instr.else) ?? []);
        if (end !== "went on") return end;
      } else return instr.op === "return" && !stack.length ? "returned" : "did more";
    }
    return "went on";
  };
  return run(body) === "returned" ? tested : undefined;
}
