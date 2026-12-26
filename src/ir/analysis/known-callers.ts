// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Which functions of a program run by its own direct calls only, so that every argument they get is in sight (#8963). */
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { forEachBodyInstruction, suspendsFunction } from "../core/node-questions.js";
import type { IrFuncRef, IrFunction, IrGlobalRef, IrInstr, IrInstrCall } from "../core/nodes.js";

/**
 * `functions` are all of the program. One that no other function calls is not among the answers: it may be a template that
 * is compiled alone, for callers that are not here. A call from a function that suspends does not count as a known one: it
 * stands in the states of its plan, which the passes on numbers leave as they are.
 */
export function functionsWithKnownCallers(
  functions: readonly IrFunction[],
  visit?: (instr: IrInstr) => void,
): ReadonlyMap<IrUnitId, IrFunction> {
  const called = new Set<IrUnitId>();
  const otherwise = new Set<IrUnitId>();
  for (const fn of functions) {
    const isPlain = !suspendsFunction(fn);
    forEachBodyInstruction(fn, (instr) => {
      visit?.(instr);
      const binding = namedBy(instr)?.binding;
      if (binding?.kind !== "unit") return;
      if (instr.kind !== "call" || !isPlain) otherwise.add(binding.unitId);
      else if (binding.unitId !== fn.unitId) called.add(binding.unitId);
    });
  }
  const isKnown = (fn: IrFunction): boolean =>
    called.has(fn.unitId) && !otherwise.has(fn.unitId) && !fn.exported && !suspendsFunction(fn);
  return new Map(functions.filter(isKnown).map((fn) => [fn.unitId, fn]));
}

/** What `units` has for the function of the program that a call names. */
export const ofCallee = <T>(units: ReadonlyMap<IrUnitId, T>, { target: { binding } }: IrInstrCall): T | undefined =>
  binding.kind === "unit" ? units.get(binding.unitId) : undefined;

/** What `instr` names: a function, which it calls or makes a value of, or a global. */
function namedBy(instr: IrInstr): IrFuncRef | IrGlobalRef | undefined {
  if (instr.kind === "closure.new") return instr.liftedFunc;
  return "target" in instr && typeof instr.target === "object" ? instr.target : undefined;
}
