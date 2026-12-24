// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Values and local variables of unknown type that get a boxed number somewhere, for the pass `split-numbers.ts`. */
import { endsInLabeledExit, forEachBodyInstruction, isPlainCarrier } from "../core/node-questions.js";
import type { IrFunction, IrInstr, IrInstrIf, IrInstrSlotWrite, IrValueId } from "../core/nodes.js";
import { testedAsNumbers } from "./tested-numbers.js";
import { irValueTypes } from "./value-types.js";

export type Side = "then" | "else";
/** An `if` whose arm at `side` boxes `number`. */
export interface NumberJoin {
  readonly instr: IrInstrIf;
  readonly side: Side;
  readonly number: IrValueId;
}

/** The boxes of `fn` and the numbers in them. */
export function numberBoxes(fn: IrFunction): Map<IrValueId, IrValueId> {
  const boxes = new Map<IrValueId, IrValueId>();
  forEachBodyInstruction(fn, (instr) => {
    if (instr.kind === "intrinsic" && instr.id === "js.number.box" && !instr.provider)
      boxes.set(instr.result!, instr.args[0]!);
  });
  return boxes;
}

/** The `if`s of `fn` with one of `boxes` in an arm, by their values. */
export function numberJoins(fn: IrFunction, boxes: ReadonlyMap<IrValueId, IrValueId>): Map<IrValueId, NumberJoin> {
  const joins = new Map<IrValueId, NumberJoin>();
  const types = irValueTypes(fn);
  forEachBodyInstruction(fn, (instr) => {
    if (instr.kind !== "if" || endsInLabeledExit(instr) || instr.alloc !== undefined) return;
    const side = (["then", "else"] as const).find((at) => boxes.has(instr[`${at}Value`]));
    if (side === undefined) return;
    const other = instr[side === "then" ? "elseValue" : "thenValue"];
    if ([instr.result!, other].every((value) => isPlainCarrier(types.get(value))))
      joins.set(instr.result!, { instr, side, number: boxes.get(instr[`${side}Value`])! });
  });
  return joins;
}

/** The slots that an instruction other than a slot read or write names, in a field called so. */
function* namedSlots(fields: object): Generator<number> {
  for (const [name, value] of Object.entries(fields)) {
    if (typeof value === "number" && name.endsWith("Slot")) yield value;
    else if (typeof value === "object" && value !== null && !Array.isArray(value)) yield* namedSlots(value);
  }
}

/**
 * The local variables of unknown type that get a boxed number somewhere, themselves or from one another, and whose
 * every read is tested for a number.
 */
export function numberSlots(fn: IrFunction, isNumeric: (value: IrValueId) => boolean): Set<number> {
  const writes: IrInstrSlotWrite[] = [];
  const reads = new Map<IrValueId, number>();
  const others = new Set<number>();
  forEachBodyInstruction(fn, (instr) => {
    if (instr.kind === "slot.read") reads.set(instr.result!, instr.slotIndex);
    else if (instr.kind === "slot.write") writes.push(instr);
    else for (const slot of namedSlots(instr)) others.add(slot);
  });
  const slots = new Set<number>();
  for (let size = -1; size !== slots.size; ) {
    size = slots.size;
    for (const { value, slotIndex } of writes)
      if (isNumeric(value) || slots.has(reads.get(value) ?? -1)) slots.add(slotIndex);
  }
  for (const slot of slots) if (others.has(slot) || fn.slots![slot]!.type.kind !== "externref") slots.delete(slot);
  const isCopy = (instr: IrInstr) => instr.kind === "slot.write" && slots.has(instr.slotIndex);
  // A slot that is out takes those with it that are copied into it.
  for (let size = -1; size !== slots.size; ) {
    size = slots.size;
    const candidates = new Set([...reads].filter(([, slot]) => slots.has(slot)).map(([value]) => value));
    const tested = testedAsNumbers(fn, candidates, isCopy);
    for (const value of candidates) if (!tested.passed.has(value)) slots.delete(reads.get(value)!);
  }
  return slots;
}
