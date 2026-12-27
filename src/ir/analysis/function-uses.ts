// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How often the values of a function are used. */
import { directUses, forEachInstrDeep, type IrFunction, type IrValueId } from "../core/nodes.js";
import { stateUpdates, terminatorUses } from "./async-plan-graph.js";
import type { PackedFunction } from "../packed/packed-function.js";
import { readingOf } from "../packed/reading.js";

/** How often each value is used, by the states of a suspended function too. */
export function useCountsIn(packed: PackedFunction): Uint32Array {
  const counts = new Uint32Array(packed.allValues);
  const count = (value: IrValueId): unknown => counts[value]!++;
  packed.forEachInstruction((instr) => packed.forEachOperand(instr, count));
  packed.forEachTerminatorUse(count);
  forEachStateUse(packed.fn, count);
  return counts;
}

export const useCountsOf = (fn: IrFunction): Uint32Array => useCountsIn(readingOf(fn));

/** Calls `count` with each use of a value in the states of a suspended function. */
export function forEachStateUse(fn: IrFunction, count: (value: IrValueId) => void): void {
  for (const state of fn.asyncPlan?.states ?? []) {
    for (const root of state.body) forEachInstrDeep(root, (instr) => directUses(instr).forEach(count));
    for (const { value } of stateUpdates(state)) count(value);
    terminatorUses(state.terminator).forEach(count);
    if (state.terminator.kind === "suspend") state.terminator.live.forEach(count);
  }
}
