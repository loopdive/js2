// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Whether a function of the program can call itself again, on its own or by way of others, while a `try` is running. */
import { guardedCycles } from "../../shared/contracts/guarded-cycles.js";
import { forEachBodyInstruction } from "../core/node-questions.js";
import { forEachInstrDeep, type IrFunction, type IrInstr, type IrInstrTry } from "../core/nodes.js";
import { closureRunsOf } from "./closure-runs.js";
import { ownEffectsOf } from "./effects.js";
import { indexCallUnits } from "./prepared-call-effects.js";
import { runtimeOperation } from "./runtime-operations.js";

/** Every function that is a value: a call that does not name its function may run any of them. */
const CLOSURES = "closures";
type Runnable = IrFunction | typeof CLOSURES;

/** `functions` are all of the program; `hasAccessors` as {@link closureRunsOf} asks it. */
export function hasGuardedRecursion(functions: readonly IrFunction[], hasAccessors: boolean): boolean {
  const runs = runnablesOf(functions, hasAccessors);
  const closures = functions.filter((fn) => fn.closureSubtype !== undefined);
  const calls = new Map<Runnable, Set<Runnable>>([[CLOSURES, new Set(closures)]]);
  const tries = new Map<IrInstrTry, Set<Runnable>>();
  for (const fn of functions) {
    const called = new Set<Runnable>();
    forEachBodyInstruction(fn, (instr) => {
      for (const each of runs(fn, instr)) called.add(each);
      if (instr.kind !== "try") return;
      const guarded = new Set<Runnable>();
      for (const root of instr.body)
        forEachInstrDeep(root, (inner) => runs(fn, inner).forEach((each) => guarded.add(each)));
      tries.set(instr, guarded);
    });
    calls.set(fn, called);
  }
  return guardedCycles(calls, tries).recursive.size > 0;
}

/** What an instruction runs itself, without what is nested in it. */
function runnablesOf(functions: readonly IrFunction[], hasAccessors: boolean) {
  const { unitOf } = indexCallUnits(functions);
  const runsClosure = closureRunsOf(hasAccessors);
  return (fn: IrFunction, instr: IrInstr): readonly Runnable[] => {
    if (instr.kind === "call") {
      const target = unitOf(instr);
      if (target) return instr.sharedMethodArity === undefined ? [target] : [target, CLOSURES];
      const operation = runtimeOperation(instr);
      if (operation) return runsClosure(fn, instr, operation) ? [CLOSURES] : [];
    }
    return ownEffectsOf(instr).writes === "any" ? [CLOSURES] : [];
  };
}
