// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Which `f64` slots are loop counters that always hold an int32 (#7683).
//
// A slot is a counter when it has a step (`IntegerRanges.stepOf`) and every
// write stores an int32. A bound that is not provable (`i <= n` with `n` a
// parameter) is left to guarded speculation.

import { forEachInstrDeep, type IrFunction, type IrInstrSlotWrite } from "../core/nodes.js";
import { stateSlotsOf } from "./effects.js";
import { int32Range } from "./integer-range.js";
import type { IntegerRanges } from "./value-ranges.js";

/** The slots of `fn` that are proven counters. */
export function countersOf(fn: IrFunction, ranges: IntegerRanges): ReadonlySet<number> {
  const writes = new Map<number, IrInstrSlotWrite[]>();
  const stateSlots = new Set<number>((fn.slots ?? []).flatMap((slot) => slot.stringBuilder?.presize?.boundSlot ?? []));
  for (const instr of fn.blocks[0]!.instrs) {
    forEachInstrDeep(instr, (nested) => {
      for (const slot of stateSlotsOf(nested)) stateSlots.add(slot);
      if (nested.kind !== "slot.write") return;
      const list = writes.get(nested.slotIndex);
      if (list) list.push(nested);
      else writes.set(nested.slotIndex, [nested]);
    });
  }

  const counters = new Set<number>();
  for (const [slot, slotWrites] of writes) {
    if (fn.slots![slot]!.type.kind !== "f64" || stateSlots.has(slot)) continue;
    const isStepped = slotWrites.some((write) => ranges.stepOf(write) !== undefined);
    if (isStepped && slotWrites.every((write) => int32Range(ranges.rangeOf(write.value)))) counters.add(slot);
  }
  return counters;
}
