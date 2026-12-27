// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8394, #9566) The slots that a loop writes, and which pass of it one has its value from. */
import { forEachInstrDeep, type IrFunction, type IrInstr, type IrValueId } from "../core/nodes.js";
import { usersIn } from "../packed/reading.js";
import { type IrLoop, type SlotDef, type SlotSsa, unguarded } from "./slot-ssa.js";
import { definitionsOf } from "./value-ranges.js";

/** Every way to `def` writes the slot in the same pass of `loop`. */
export function isWrittenFirst(def: SlotDef, loop: IrLoop, seen = new Set<SlotDef>()): boolean {
  const value = unguarded(def);
  if (value.kind !== "merge") return value.kind === "write";
  if (seen.has(value)) return true;
  seen.add(value);
  return value.loop !== loop && value.inputs.every((input) => isWrittenFirst(input, loop, seen));
}

/** Some way to `def` has the value from `loop`, whose instructions are `inside`. */
export function seesLoop(def: SlotDef, loop: IrLoop, inside: ReadonlySet<IrInstr>, seen = new Set<SlotDef>()): boolean {
  const value = unguarded(def);
  if (value.kind !== "merge") return value.kind === "unknown" || (value.kind === "write" && inside.has(value.write));
  if (seen.has(value)) return false;
  seen.add(value);
  return value.loop === loop || value.inputs.some((input) => seesLoop(input, loop, inside, seen));
}

/** Whether something behind `loop`, or the next run of it, reads what it wrote to `slot`. `inside` is what it holds. */
export function outlives(
  slot: number,
  loop: IrLoop,
  inside: ReadonlySet<IrInstr>,
  fn: IrFunction,
  { reaching }: SlotSsa,
): boolean {
  const defs = definitionsOf(fn);
  const [behind, inNextRun] = [new Set<SlotDef>(), new Set<SlotDef>()];
  return [...usersIn(fn).reads.of(slot)].some((value) => {
    const read = value as IrValueId;
    const def = reaching.get(read)!;
    return inside.has(defs.get(read)!)
      ? seesEarlierRun(def, loop, inside, inNextRun)
      : seesLoop(def, loop, inside, behind);
  });
}

/** A read in `loop` that `def` reaches can have what an earlier run of `loop` wrote, as in `for (…) { for (…) n++; }`. */
function seesEarlierRun(def: SlotDef, loop: IrLoop, inside: ReadonlySet<IrInstr>, seen: Set<SlotDef>): boolean {
  const value = unguarded(def);
  if (value.kind !== "merge") return value.kind === "unknown";
  if (value.loop === loop) return seesLoop(value.inputs[0]!, loop, inside);
  if (seen.has(value)) return false;
  seen.add(value);
  return value.inputs.some((input) => seesEarlierRun(input, loop, inside, seen));
}

export function slotsWrittenIn(loop: IrLoop): ReadonlySet<number> {
  const written = new Set<number>();
  forEachInstrDeep(loop, (instr) => {
    if (instr.kind === "slot.write") written.add(instr.slotIndex);
  });
  return written;
}
