// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10111) Which part of a pass through a loop can wait until the pass has made all its tests. */
import { isBranch } from "../core/node-questions.js";
import { directUses, forEachInstrDeep, type IrInstr, type IrValueId } from "../core/nodes.js";
import { effectsOf, type IrEffects } from "./effects.js";
import { joinMemory, memoryOverlaps, NO_MEMORY, touchesMemory } from "./memory-kinds.js";
import { isNumberBox } from "./number-homes.js";
import { isIrLoop, type IrLoop } from "./slot-ssa.js";
import { hasRareArm, usualArm, type IrBranch } from "./usual-arms.js";

/**
 * What a turn of the usual arms does behind its last test, so that it can be given up at each test as if it had not begun:
 * its stores, and what needs them. Nothing where a test needs a store of the same turn, or where a turn does more than read
 * and store. The tests are those in front of a usual arm, those of its answer behind it, and the condition of the loop.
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
  /** The arms may hold tests themselves, as long as nothing is stored in them or in front of them. */
  const visitArms = (branch: IrBranch): boolean =>
    behind.size === 0 && visit(branch.then) && visit(branch.else) && behind.size === 0;
  const visit = (buffer: readonly IrInstr[]): boolean =>
    buffer.every((instr) => {
      if (hasRareArm(instr)) {
        const { instrs, value } = usualArm(instr);
        if (values.has(instr.cond) || !visit(instrs)) return false;
        if (value === undefined || !values.has(value)) return true;
        values.add(instr.result!);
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
      behind.add(instr);
      if (instr.result !== null) values.add(instr.result);
      for (const slot of own.writeSlots) slots.add(slot);
      stored = joinMemory(stored, own.writes);
      return true;
    });
  return visit(loop.cond) && !values.has(loop.condValue) && visit(body) ? behind : undefined;
}

/** Whether `holds` for the instruction or one inside of it. */
function someInstr(root: IrInstr, holds: (instr: IrInstr) => boolean): boolean {
  let found = false;
  forEachInstrDeep(root, (instr) => (found ||= holds(instr)));
  return found;
}
