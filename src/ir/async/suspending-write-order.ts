// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * (#8714) What the instructions of a suspending body write, and in which order they write a slot and use a value. The
 * state graph (`suspending-state-graph.ts`) holds slots as values, so it asks here which of them a write may change.
 */

import { stateSlotsOf } from "../analysis/effects.js";
import { collectUses, forEachInstrDeep, type IrInstr, type IrValueId } from "../nodes.js";

/** The slots `instrs` write, at any depth, (#8139) also those an instruction writes without a `slot.write`. */
export function writtenSlots(...buffers: (readonly IrInstr[])[]): Set<number> {
  const written = new Set<number>();
  for (const instr of buffers.flat())
    forEachInstrDeep(instr, (nested) => {
      if (nested.kind === "slot.write") written.add(nested.slotIndex);
      for (const slot of stateSlotsOf(nested)) written.add(slot);
    });
  return written;
}

/** The writes and uses of one buffer, whose `tailUses` are read after its last instruction. */
export class WriteOrder {
  /** The index of the last instruction that uses a value, at any depth. */
  private readonly lastUse = new Map<IrValueId, number>();
  /** Per slot, the first index whose uses see each write, the last write first. */
  private readonly writes = new Map<number, number[]>();

  constructor(instrs: readonly IrInstr[], tailUses: readonly IrValueId[]) {
    for (const value of tailUses) this.lastUse.set(value, instrs.length);
    for (let index = instrs.length - 1; index >= 0; index--) {
      const instr = instrs[index]!;
      for (const value of collectUses(instr, { deep: true }))
        if (!this.lastUse.has(value)) this.lastUse.set(value, index);
      // A plain write reads its value before it changes the slot; any other instruction may use one after its write.
      const seen = instr.kind === "slot.write" ? index + 1 : index;
      for (const slot of writtenSlots([instr])) {
        const positions = this.writes.get(slot);
        if (positions) positions.push(seen);
        else this.writes.set(slot, [seen]);
      }
    }
  }

  /**
   * Whether `value`, the result of the instruction at `index`, is used after a later write of `slot`. The indices of
   * successive calls ascend: a write passed is dropped, so that a buffer is asked in linear time.
   */
  outlivesWrite(value: IrValueId, index: number, slot: number): boolean {
    const positions = this.writes.get(slot) ?? [];
    while (positions.length > 0 && positions.at(-1)! <= index) positions.pop();
    const next = positions.at(-1);
    return next !== undefined && next <= (this.lastUse.get(value) ?? -1);
  }
}
