// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrSlotDef } from "../core/nodes.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { F64 } from "./dynamic-value-types.js";

type Expand = (instr: IrInstr) => readonly IrInstr[];

export interface NumberSlots {
  readonly slotTypes: (slots: readonly IrSlotDef[]) => readonly IrSlotDef[];
  readonly expand: Expand;
}

/**
 * (#8624) The slots `numbers` (`carrier-kind-flow.ts`) without a carrier: read and written unboxed. The pairs of boxes
 * this leaves cancel (`forward-boxed-numbers.ts`).
 */
export const numberSlots = (b: ObjectStaticBuilders, numbers: ReadonlySet<number>, expand: Expand): NumberSlots => ({
  slotTypes: (slots) => slots.map((slot) => (numbers.has(slot.index) ? { ...slot, type: { kind: "f64" } } : slot)),
  expand: (instr) => {
    if ((instr.kind !== "slot.read" && instr.kind !== "slot.write") || !numbers.has(instr.slotIndex))
      return expand(instr);
    const number = b.fresh();
    return instr.kind === "slot.read"
      ? [{ ...instr, result: number, resultType: F64 }, b.intrinsic(instr, "js.number.box", [number])]
      : [b.intrinsic(instr, "js.number.unbox", [instr.value], number), { ...instr, value: number }];
  },
});
