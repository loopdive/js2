// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8394, #9566) The slots that a loop writes, and which pass of it one has its value from. */
import { forEachInstrDeep, type IrFunction, type IrInstr, type IrValueId } from "../core/nodes.js";
import { usersIn } from "../packed/reading.js";
import { type IrLoop, type SlotDef, type SlotSsa, type SlotValue, unguarded } from "./slot-ssa.js";
import { definitionsOf } from "./value-ranges.js";

/** Every way to `def` writes the slot in the same pass of `loop`. */
export const isWrittenFirst = (def: SlotDef, loop: IrLoop): boolean =>
  !comesFrom(def, (value) => (value.kind === "merge" ? value.loop === loop : value.kind !== "write"));

/** Some way to `def` has the value from `loop`, whose instructions are `inside`. */
export const seesLoop = (def: SlotDef, loop: IrLoop, inside: ReadonlySet<IrInstr>, seen?: Set<SlotValue>): boolean =>
  comesFrom(
    def,
    (value) =>
      value.kind === "unknown" ||
      (value.kind === "merge" && value.loop === loop) ||
      (value.kind === "write" && inside.has(value.write)),
    seen,
  );

/** Whether something behind `loop`, or the next run of it, reads what it wrote to `slot`. `inside` is what it holds. */
export function outlives(
  slot: number,
  loop: IrLoop,
  inside: ReadonlySet<IrInstr>,
  fn: IrFunction,
  { reaching }: SlotSsa,
): boolean {
  const defs = definitionsOf(fn);
  const [behind, inNextRun] = [new Set<SlotValue>(), new Set<SlotValue>()];
  /** What an earlier run of `loop` wrote reaches it, as in `for (…) { for (…) n++; }`. */
  const isEarlierRun = (value: SlotValue): boolean =>
    value.kind === "unknown" ||
    (value.kind === "merge" && value.loop === loop && seesLoop(value.inputs[0]!, loop, inside));
  return [...usersIn(fn).reads.of(slot)].some((value) => {
    const read = value as IrValueId;
    const def = reaching.get(read)!;
    return inside.has(defs.get(read)!) ? comesFrom(def, isEarlierRun, inNextRun) : seesLoop(def, loop, inside, behind);
  });
}

/** Whether `isSource` holds for a value on some way to `def`. No way goes on behind one that is already `seen`. */
function comesFrom(def: SlotDef, isSource: (value: SlotValue) => boolean, seen = new Set<SlotValue>()): boolean {
  const open = [def];
  for (let next = open.pop(); next; next = open.pop()) {
    const value = unguarded(next);
    if (seen.has(value)) continue;
    seen.add(value);
    if (isSource(value)) return true;
    if (value.kind === "merge") open.push(...value.inputs);
  }
  return false;
}

export function slotsWrittenIn(loop: IrLoop): ReadonlySet<number> {
  const written = new Set<number>();
  forEachInstrDeep(loop, (instr) => {
    if (instr.kind === "slot.write") written.add(instr.slotIndex);
  });
  return written;
}
