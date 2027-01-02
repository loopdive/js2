// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10111) Which part of a pass through a loop can wait until the pass has made all its tests. */
import { isBranch, someInstr } from "../core/node-questions.js";
import { directUses, type IrInstr, type IrValueId } from "../core/nodes.js";
import { effectsOf, type IrEffects } from "./effects.js";
import { joinMemory, memoryOverlaps, NO_MEMORY, touchesMemory } from "./memory-kinds.js";
import { isNumberBox } from "./number-homes.js";
import { isIrLoop, type IrLoop } from "./slot-ssa.js";
import { hasRareArm, usualArm, type IrBranch } from "./usual-arms.js";

/**
 * What a turn of the usual arms does behind its last test, so that it can be given up at each test as if it had not begun:
 * its stores, and what needs them. Nothing where a test needs a store of the same turn, or where a turn does more than read
 * and store. The tests are those in front of a usual arm, those of its answer behind it, and the condition of the loop.
 * (#11096) What an arm of another branch stores stays there, if no test follows.
 */
export function workBehindTests(
  loop: IrLoop,
  body: readonly IrInstr[],
  testsAnswer: (branch: IrBranch) => boolean,
  effects: Map<IrInstr, IrEffects>,
): ReadonlySet<IrInstr> | undefined {
  const behind = new Set<IrInstr>();
  const values = new Set<IrValueId>();
  const slots = new Set<number>();
  let stored = NO_MEMORY;
  const needsStore = (instr: IrInstr, { reads, writes, readSlots, writeSlots }: IrEffects): boolean =>
    touchesMemory(writes) ||
    memoryOverlaps(reads, stored) ||
    [...readSlots, ...writeSlots].some((slot) => slots.has(slot)) ||
    someInstr(instr, (part) => directUses(part).some((value) => values.has(value)));
  /** Whether an arm has stored something, which stays in its place. So no test may follow. */
  let isStored = false;
  const visitArms = (branch: IrBranch): boolean => {
    const [storedBefore, wasStored] = [stored, isStored];
    if (behind.size > 0 || !visit(branch.then, true)) return false;
    const [storedThen, isStoredThen] = [stored, isStored];
    [stored, isStored] = [storedBefore, wasStored];
    const answer = visit(branch.else, true);
    stored = joinMemory(stored, storedThen);
    isStored ||= isStoredThen;
    return answer;
  };
  const visit = (buffer: readonly IrInstr[], inArm = false): boolean =>
    buffer.every((instr) => {
      if (hasRareArm(instr)) {
        const { instrs, value } = usualArm(instr);
        if (isStored || values.has(instr.cond) || !visit(instrs, inArm)) return false;
        if (value !== undefined && values.has(value)) values.add(instr.result!);
        else if (!isStored) return true;
        return !testsAnswer(instr);
      }
      if (isBranch(instr) && someInstr(instr, hasRareArm)) return visitArms(instr);
      if (instr.kind === "slot.write") {
        if (values.has(instr.value)) slots.add(instr.slotIndex);
        else slots.delete(instr.slotIndex);
        return true;
      }
      const own = effectsOf(instr, effects);
      if (own.control || own.throws || own.allSlots || own.writes === "any") return false;
      if (someInstr(instr, isIrLoop)) return false;
      // Nobody can tell a boxed number from another one of the same number, and most are for a rare arm alone.
      if (!isNumberBox(instr) && (own.creates || someInstr(instr, ({ alloc }) => alloc !== undefined))) return false;
      if (!needsStore(instr, own)) return true;
      stored = joinMemory(stored, own.writes);
      if (inArm) return (isStored = true);
      behind.add(instr);
      if (instr.result !== null) values.add(instr.result);
      for (const slot of own.writeSlots) slots.add(slot);
      return true;
    });
  return visit(loop.cond) && !isStored && !values.has(loop.condValue) && visit(body) ? behind : undefined;
}
