// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Values and local variables of unknown type that get a boxed number somewhere, for the pass `split-numbers.ts`. */
import { endsInLabeledExit, forEachBodyInstruction, isPlainCarrier } from "../core/node-questions.js";
import type { IrFunction, IrInstr, IrInstrIf, IrInstrIntrinsic, IrInstrSlotWrite, IrValueId } from "../core/nodes.js";
import { stateSlotsOf } from "./effects.js";
import { leastFixpoint } from "./least-fixpoint.js";
import { testedAsNumbers } from "./tested-numbers.js";
import { irValueTypes } from "./value-types.js";

export type Side = "then" | "else";
/** An `if` whose arm at `side` boxes `number`. */
export interface NumberJoin {
  readonly instr: IrInstrIf;
  readonly side: Side;
  readonly number: IrValueId;
}

export const isNumberBox = (instr: IrInstr): instr is IrInstrIntrinsic =>
  instr.kind === "intrinsic" && instr.id === "js.number.box" && !instr.provider;

/** The boxes of `fn` and the numbers in them. */
export function numberBoxes(fn: IrFunction): Map<IrValueId, IrValueId> {
  const boxes = new Map<IrValueId, IrValueId>();
  forEachBodyInstruction(fn, (instr) => {
    if (isNumberBox(instr)) boxes.set(instr.result!, instr.args[0]!);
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

/** A write of a value of unknown type to one of `slots`, which takes the parts of the value over. */
export const copiesInto =
  (slots: ReadonlySet<number>) =>
  (instr: IrInstr): boolean =>
    instr.kind === "slot.write" && slots.has(instr.slotIndex);

/** What the instructions of `fn` do with the slots of unknown type that they only read and write. */
export function slotAccesses(fn: IrFunction) {
  const slots = new Set((fn.slots ?? []).filter(({ type }) => type.kind === "externref").map(({ index }) => index));
  const reads = new Map<IrValueId, number>();
  const writes: IrInstrSlotWrite[] = [];
  forEachBodyInstruction(fn, (instr) => {
    if (instr.kind === "slot.read") reads.set(instr.result!, instr.slotIndex);
    else if (instr.kind === "slot.write") writes.push(instr);
    // Embedded Wasm can name any slot.
    else if (instr.kind === "raw.wasm") slots.clear();
    else for (const slot of stateSlotsOf(instr)) slots.delete(slot);
  });
  return { slots, reads, writes };
}

/** The entries of `rows` by what `keyOf` answers. */
export function grouped<K, T>(rows: Iterable<T>, keyOf: (row: T) => K): (key: K) => readonly T[] {
  const groups = new Map<K, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return (key) => groups.get(key) ?? [];
}

/**
 * The local variables of unknown type that get a boxed number, themselves or from one another, that a number test, an
 * unbox or another one of them reads, and whose other reads need fewer boxes than the assignments make.
 */
export function numberSlots(fn: IrFunction, isNumeric: (value: IrValueId) => boolean): Set<number> {
  const { slots, reads, writes } = slotAccesses(fn);
  const writesTo = grouped(writes, ({ slotIndex }) => slotIndex);
  const getsNumber = leastFixpoint((slot: number): boolean =>
    writesTo(slot).some(({ value }) => isNumeric(value) || (reads.has(value) && getsNumber(reads.get(value)!))),
  );
  for (const slot of slots) if (!getsNumber(slot)) slots.delete(slot);
  const sum = (weights: number[]): number => weights.reduce((a, b) => a + b, 0);
  const copiesOf = grouped(writes, ({ value }) => reads.get(value));
  // A slot that stays whole can take the reason from another one (`isNeedlessShortcut`).
  for (let before = -1; before !== slots.size; ) {
    before = slots.size;
    const candidates = new Set([...reads.keys()].filter((value) => slots.has(reads.get(value)!)));
    const { tested, boxes, copies } = testedAsNumbers(fn, candidates, copiesInto(slots));
    const readsOf = grouped(candidates, (value) => reads.get(value)!);
    const pays = (slot: number): boolean => {
      const boxesAtReads = sum(readsOf(slot).map((value) => boxes.get(value) ?? 0));
      const boxesAtWrites = sum(writesTo(slot).map((write) => (isNumeric(write.value) ? copies.get(write)! : 0)));
      return readsOf(slot).some((value) => tested.has(value)) && (boxesAtReads === 0 || boxesAtReads < boxesAtWrites);
    };
    const staysWhole = leastFixpoint(
      (slot: number): boolean =>
        !slots.has(slot) || !pays(slot) || copiesOf(slot).some(({ slotIndex }) => staysWhole(slotIndex)),
    );
    for (const slot of [...slots].filter(staysWhole)) slots.delete(slot);
  }
  return slots;
}
