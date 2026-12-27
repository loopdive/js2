// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10111) What the usual turns of a loop do with the same result each time, so that a copy of the loop does it once. */
import { directUses, type IrInstr, type IrValueId } from "../core/nodes.js";
import { isBranch } from "../core/node-questions.js";
import { effectsOf, type IrEffects } from "./effects.js";
import { joinMemory, memoryOverlaps, NO_MEMORY } from "./memory-kinds.js";
import { neverFails, receiverOf } from "./speculation.js";
import { hasRareArm, usualArm } from "./usual-turns.js";

/**
 * The instructions of `steps` that answer the same in each turn, and the branches with a rare arm whose test does. They
 * stay in the order of the turn, so what may fail is still behind the test of what it reads from. `parts` is all that a
 * usual turn may run.
 */
export function steadyStepsOf(
  steps: readonly IrInstr[],
  parts: readonly IrInstr[],
  written: ReadonlySet<number>,
  effects: Map<IrInstr, IrEffects>,
): ReadonlySet<IrInstr> {
  const definitions = new Map(steps.map((instr) => [instr.result!, instr]));
  const stored = parts
    .filter((instr) => !isBranch(instr))
    .reduce((memory, instr) => joinMemory(memory, effectsOf(instr, effects).writes), NO_MEMORY);
  const steady = new Set<IrInstr>();
  const changing = new Set<IrValueId>();
  const isSteadyRead = (instr: IrInstr): boolean => {
    if (!neverFails(instr, definitions) && receiverOf(instr) === undefined && instr.kind !== "coerce.from_externref")
      return false;
    const { reads, readSlots } = effectsOf(instr, effects);
    return !memoryOverlaps(stored, reads) && ![...readSlots].some((slot) => written.has(slot));
  };
  for (const instr of steps) {
    const isTest = hasRareArm(instr);
    const value = isTest ? usualArm(instr).value : undefined;
    const uses = isTest ? [instr.cond] : directUses(instr);
    const isSteady =
      !uses.some((use) => changing.has(use)) && (isTest || (instr.result !== null && isSteadyRead(instr)));
    if (isSteady) steady.add(instr);
    if (instr.result !== null && (isTest ? changing.has(value!) : !isSteady)) changing.add(instr.result);
  }
  return steady;
}
