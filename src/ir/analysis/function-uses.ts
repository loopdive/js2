// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How often the values of a function are used, and by which instructions. */
import {
  collectTerminatorUses,
  collectUses,
  type IrBlock,
  directUses,
  forEachInstrDeep,
  type IrFunction,
  type IrInstr,
  type IrValueId,
} from "../core/nodes.js";
import { stateUpdates, terminatorUses } from "./async-plan-graph.js";
import type { PackedFunction } from "../packed/packed-function.js";
import { readingOf, usersIn } from "../packed/reading.js";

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

/** Answers the instructions of `fn` that use a value, for a step that works on objects. */
export function instructionsUsing(fn: IrFunction): (value: IrValueId) => readonly IrInstr[] {
  const { sources } = readingOf(fn);
  const { users } = usersIn(fn);
  return (value) => Array.from(users.of(value), (user) => sources[user]!);
}

/** A return or a deeply nested operand can be the only use of a captured binding. */
export const blockUses = (block: IrBlock, matches: (value: IrValueId) => boolean): boolean =>
  collectTerminatorUses(block).some(matches) ||
  block.instrs.some((instr) => collectUses(instr, { deep: true }).some(matches));
