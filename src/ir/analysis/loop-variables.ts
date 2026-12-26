// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Which numbers a loop shares with the code around it in the slots that it writes (#9659). */
import { forEachInstrDeep, type IrFunction, type IrInstr, type IrValueId } from "../core/nodes.js";
import { forEachBodyInstruction } from "../core/node-questions.js";
import { stateSlotsOf } from "./effects.js";
import { unguarded, type IrLoop, type SlotDef, type SlotSsa, type SlotValue } from "./slot-ssa.js";

export interface LoopVariable {
  /** The loop, or code behind it, may read what the slot holds in front of it. */
  readonly comesIn: boolean;
  /** Code behind the loop, or a later run of the loop, may read what it leaves there. */
  readonly goesOut: boolean;
}

const UNKNOWN: SlotDef = { kind: "unknown" };

/** The f64 slots that `loop` of `fn` writes. */
export function loopVariablesOf(
  loop: IrLoop,
  fn: IrFunction,
  { reaching }: SlotSsa,
): ReadonlyMap<number, LoopVariable> {
  const writes = new Set<IrInstr>();
  const written = new Set<number>();
  const readInside = new Set<IrValueId>();
  const owned = new Set<number>();
  forEachInstrDeep(loop, (instr) => {
    if (instr.kind === "slot.write") {
      writes.add(instr);
      written.add(instr.slotIndex);
    }
    if (instr.kind === "slot.read") readInside.add(instr.result!);
    for (const slot of stateSlotsOf(instr)) owned.add(slot);
  });

  const reads = new Map([...written].map((slot) => [slot, [] as IrValueId[]]));
  forEachBodyInstruction(fn, (instr) => {
    if (instr.kind === "slot.read") reads.get(instr.slotIndex)?.push(instr.result!);
  });

  const variableIn = (slot: number): LoopVariable => {
    let [comesIn, goesOut] = [false, false];
    const [seenInside, seenOutside] = [new Set<SlotValue>(), new Set<SlotValue>()];
    /** `isInside` as long as the way back from the read has not left the loop at its head. */
    const visit = (def: SlotDef, isInside: boolean): void => {
      const value = unguarded(def);
      const seen = isInside ? seenInside : seenOutside;
      if (seen.has(value)) return;
      seen.add(value);
      if (value.kind === "merge") {
        // The first input of a loop's merge is what comes in.
        const isHead = isInside && value.loop === loop;
        comesIn ||= isHead;
        value.inputs.forEach((input, at) => visit(input, isInside && !(isHead && at === 0)));
        return;
      }
      const isOwn = value.kind === "write" && writes.has(value.write);
      comesIn ||= isInside && !isOwn;
      goesOut ||= (!isInside && isOwn) || value.kind === "unknown";
    };
    for (const read of reads.get(slot)!) visit(reaching.get(read) ?? UNKNOWN, readInside.has(read));
    // A loop that is left before it writes the slot leaves what came in.
    return { comesIn: comesIn || goesOut, goesOut };
  };
  const isNumber = (slot: number): boolean => fn.slots![slot]!.type.kind === "f64" && !owned.has(slot);
  return new Map([...written].filter(isNumber).map((slot) => [slot, variableIn(slot)]));
}
