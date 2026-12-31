// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9414) The runtime sets up each part of the realm when a program first needs it, and every later use asks whether that
// has happened. A program whose top-level code ran while compiling has done many of these setups already.

import { opNumber } from "./operation-numbers.js";
import type { PackedCode, PackedFunction, PackedStorage } from "./packed-code.js";

const GLOBAL_GET = opNumber("global.get");
const GLOBAL_SET = opNumber("global.set");
const CONSTANT = opNumber("i32.const");
const EQUAL = opNumber("i32.eq");
const RETURN = opNumber("return");

/**
 * `module` without the code of setups that are done. A setup keeps its progress in a global, tests that first and
 * returns when it is done. If nothing else writes the global, it does so forever.
 * `globalValue` gives the value of a global, an i32 as a number.
 */
export function withoutFinishedSetups<M extends PackedStorage>(module: M, globalValue: (global: number) => unknown): M {
  const { code } = module;
  const written = new Set(module.exports.flatMap(({ desc }) => (desc.kind === "global" ? [desc.index] : [])));
  const isWritten = (globals: ReadonlySet<number>): boolean => [...globals].some((global) => written.has(global));
  const finished = new Map<PackedFunction, ReadonlySet<number>>();
  const others: PackedFunction[] = [];
  for (const fn of module.functions) {
    const tested = testedUntilReturn(code, fn.list, globalValue);
    if (tested && !isWritten(tested)) finished.set(fn, tested);
    else others.push(fn);
  }
  // What a function that stays stores can keep others, whose stores then count, too.
  for (const { list } of others) {
    code.walk(list, (row) => void (code.op[row] === GLOBAL_SET && written.add(code.word(row, 0))));
    for (const [fn, tested] of finished)
      if (isWritten(tested)) {
        finished.delete(fn);
        others.push(fn);
      }
  }
  if (!finished.size) return module;
  const nothing = code.pack([]);
  const functions = module.functions.map((fn) => (finished.has(fn) ? { ...fn, locals: [], list: nothing } : fn));
  return { ...module, functions };
}

/** The globals that a function without results tests until it returns, or nothing when it does more than that. */
function testedUntilReturn(
  code: PackedCode,
  body: number,
  globalValue: (global: number) => unknown,
): ReadonlySet<number> | undefined {
  const tested = new Set<number>();
  const stack: number[] = [];
  const run = (list: number): "returned" | "went on" | "did more" => {
    for (let row = code.start(list); row < code.end(list); row++) {
      const op = code.op[row]!;
      const kept = code.kept(row);
      if (op === GLOBAL_GET) {
        const global = code.word(row, 0);
        const value = globalValue(global);
        if (typeof value !== "number") return "did more";
        tested.add(global);
        stack.push(value);
      } else if (op === CONSTANT) stack.push(code.word(row, 0));
      else if (op === EQUAL) {
        const right = stack.pop();
        stack.push(Number(stack.pop() === right));
      } else if (kept?.instr.op === "if") {
        const arm = kept.nested[stack.pop() ? 0 : 1];
        const end = arm === undefined ? "went on" : run(arm);
        if (end !== "went on") return end;
      } else return op === RETURN && !stack.length ? "returned" : "did more";
    }
    return "went on";
  };
  return run(body) === "returned" ? tested : undefined;
}
