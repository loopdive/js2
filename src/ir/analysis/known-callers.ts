// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Which functions of a program run by its own direct calls only, so that every argument they get is in sight (#8963). */
import { strongComponents } from "../../shared/contracts/strong-components.js";
import { functionContents, type CallableUse } from "./function-contents.js";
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
export function namedBy(instr: IrInstr): IrFuncRef | IrGlobalRef | undefined {
  if (instr.kind === "closure.new") return instr.liftedFunc;
  return "target" in instr && typeof instr.target === "object" ? instr.target : undefined;
}

/** Rebind each body's indexed calls against this program. A new callee or a
 * changed backedge can change recursion even for an unchanged caller. */
export function directCallGraph(
  functions: readonly IrFunction[],
  duplicate: (id: IrUnitId) => string,
  visit: (caller: IrFunction, call: IrInstrCall, target: IrFunction, site: CallableUse) => void,
) {
  const byUnitId = new Map<IrUnitId, IrFunction>();
  for (const fn of functions) {
    if (byUnitId.has(fn.unitId)) throw new Error(duplicate(fn.unitId));
    byUnitId.set(fn.unitId, fn);
  }
  const edges = new Map<IrUnitId, Set<IrUnitId>>();
  for (const fn of functions) {
    const targets = new Set<IrUnitId>();
    edges.set(fn.unitId, targets);
    for (const site of functionContents(fn).callables) {
      if (site.blockIdx === undefined || site.instr.kind !== "call") continue;
      const target = ofCallee(byUnitId, site.instr);
      if (!target) continue;
      targets.add(target.unitId);
      visit(fn, site.instr, target, site);
    }
  }
  const calleesFirst = strongComponents(byUnitId.keys(), (id) => edges.get(id)!);
  const recursiveSet = new Set<IrUnitId>();
  for (const group of calleesFirst)
    if (group.length > 1 || edges.get(group[0]!)!.has(group[0]!)) for (const id of group) recursiveSet.add(id);
  return { byUnitId, calleesFirst, recursiveSet };
}
