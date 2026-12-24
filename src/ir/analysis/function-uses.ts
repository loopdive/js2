// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How often a function uses each of its values. */
import { collectTerminatorUses, directUses, type IrFunction, type IrValueId } from "../core/nodes.js";
import { forEachBodyInstruction } from "../core/node-questions.js";
import { stateUpdates, terminatorUses } from "./async-plan-graph.js";

export function useCountsOf(fn: IrFunction): Map<IrValueId, number> {
  const counts = new Map<IrValueId, number>();
  const count = (value: IrValueId): unknown => counts.set(value, (counts.get(value) ?? 0) + 1);
  forEachBodyInstruction(fn, (instr) => directUses(instr).forEach(count));
  for (const block of fn.blocks) collectTerminatorUses(block).forEach(count);
  for (const state of fn.asyncPlan?.states ?? []) {
    for (const { value } of stateUpdates(state)) count(value);
    terminatorUses(state.terminator).forEach(count);
    if (state.terminator.kind === "suspend") state.terminator.live.forEach(count);
  }
  return counts;
}
