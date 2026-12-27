// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Values and local variables of unknown type that get a boxed number somewhere, for the pass `split-numbers.ts`. */
import { isPlainCarrier } from "../core/node-questions.js";
import type { IrInstr, IrInstrIntrinsic, IrInstrSlotRead, IrInstrSlotWrite, IrValueId } from "../core/nodes.js";
import { operation } from "../packed/operations.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { stateSlotsOf } from "./effects.js";
import { leastFixpoint } from "./least-fixpoint.js";
import { testedAsNumbers } from "./tested-numbers.js";
import { irValueTypes } from "./value-types.js";

/** The arm of an `if`: the place of its buffer, and with one more that of its value among the operands. */
export const [THEN, ELSE] = [0, 1] as const;
export type Side = typeof THEN | typeof ELSE;
/** An `if` whose arm at `side` boxes `number`. */
export interface NumberJoin {
  readonly side: Side;
  readonly number: number;
}

export const NUMBER_BOX = operation("js.number.box");
const IF = operation("if");
const SLOT_READ = operation("slot.read");
const SLOT_WRITE = operation("slot.write");
const RAW_WASM = operation("raw.wasm");
const JUMP = operation("br.label");

export const isNumberBox = (instr: IrInstr): instr is IrInstrIntrinsic =>
  instr.kind === "intrinsic" && instr.id === "js.number.box" && !instr.provider;

/** The slot that a `slot.read` or a `slot.write` names. */
export const slotOf = (packed: PackedFunction, instr: number): number =>
  (packed.sources[instr] as IrInstrSlotRead | IrInstrSlotWrite).slotIndex;

/** The boxes of `packed` and the numbers in them. */
export function numberBoxes(packed: PackedFunction): Map<number, number> {
  const boxes = new Map<number, number>();
  for (const instr of packed.inOrder())
    if (packed.operationOf(instr) === NUMBER_BOX) boxes.set(packed.result[instr]!, packed.operandOf(instr, 0));
  return boxes;
}

/** Whether `instr` is an `if` with a value to whose arms a pass can append: none ends in a labeled exit. */
export function isOpenJoin(packed: PackedFunction, instr: number): boolean {
  if (packed.operationOf(instr) !== IF) return false;
  for (const side of [THEN, ELSE]) {
    const last = packed.lastOf(packed.bufferOf(instr, side));
    if (last !== NONE && packed.operationOf(last) === JUMP) return false;
  }
  return true;
}

/** The `if`s of `packed` with one of `boxes` in an arm, by their values. */
export function numberJoins(packed: PackedFunction, boxes: ReadonlyMap<number, number>): Map<number, NumberJoin> {
  const joins = new Map<number, NumberJoin>();
  if (boxes.size === 0) return joins;
  const types = irValueTypes(packed.fn);
  const isCarrier = (value: number): boolean => isPlainCarrier(types.get(value as IrValueId));
  for (const instr of packed.inOrder()) {
    if (packed.operationOf(instr) !== IF) continue;
    const [thenValue, elseValue] = [packed.operandOf(instr, 1), packed.operandOf(instr, 2)];
    const side = boxes.has(thenValue) ? THEN : ELSE;
    const [boxed, other] = side === THEN ? [thenValue, elseValue] : [elseValue, thenValue];
    const number = boxes.get(boxed);
    if (number === undefined || packed.alloc[instr] !== NONE || !isOpenJoin(packed, instr)) continue;
    const result = packed.result[instr]!;
    if (isCarrier(result) && isCarrier(other)) joins.set(result, { side, number });
  }
  return joins;
}

/** The values that are read from slots and written to them. */
export interface SlotAccesses {
  /** The slots of unknown type that instructions only read and write. */
  readonly slots: Set<number>;
  /** The slot that each value is read from. */
  readonly reads: ReadonlyMap<number, number>;
  readonly writes: readonly SlotWrite[];
}
interface SlotWrite {
  readonly instr: number;
  readonly slot: number;
  readonly value: number;
}

export function slotAccesses(packed: PackedFunction): SlotAccesses {
  const slots = new Set<number>();
  for (const { index, type } of packed.fn.slots ?? []) if (type.kind === "externref") slots.add(index);
  const reads = new Map<number, number>();
  const writes: SlotWrite[] = [];
  if (slots.size === 0) return { slots, reads, writes };
  for (const instr of packed.inOrder()) {
    const operation = packed.operationOf(instr);
    if (operation === SLOT_READ) reads.set(packed.result[instr]!, slotOf(packed, instr));
    else if (operation === SLOT_WRITE)
      writes.push({ instr, slot: slotOf(packed, instr), value: packed.operandOf(instr, 0) });
    // Embedded Wasm can name any slot.
    else if (operation === RAW_WASM) slots.clear();
    else for (const slot of stateSlotsOf(packed.sources[instr]!)) slots.delete(slot);
  }
  return { slots, reads, writes };
}

/** The entries of `rows` by what `keyOf` answers. */
function grouped<K, T>(rows: Iterable<T>, keyOf: (row: T) => K): (key: K) => readonly T[] {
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
export function numberSlots(packed: PackedFunction, isNumeric: (value: number) => boolean): Set<number> {
  const { slots, reads, writes } = slotAccesses(packed);
  const writesTo = grouped(writes, ({ slot }) => slot);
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
    const { tested, boxes, copies } = testedAsNumbers(packed, candidates, slots);
    const readsOf = grouped(candidates, (value) => reads.get(value)!);
    const pays = (slot: number): boolean => {
      const boxesAtReads = sum(readsOf(slot).map((value) => boxes.get(value) ?? 0));
      const boxesAtWrites = sum(writesTo(slot).map(({ instr, value }) => (isNumeric(value) ? copies.get(instr)! : 0)));
      return readsOf(slot).some((value) => tested.has(value)) && (boxesAtReads === 0 || boxesAtReads < boxesAtWrites);
    };
    const staysWhole = leastFixpoint(
      (slot: number): boolean =>
        !slots.has(slot) || !pays(slot) || copiesOf(slot).some((copy) => staysWhole(copy.slot)),
    );
    for (const slot of [...slots].filter(staysWhole)) slots.delete(slot);
  }
  return slots;
}
