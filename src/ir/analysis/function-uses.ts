// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Where the values and the slots of a function are used. */
import {
  collectTerminatorUses,
  directUses,
  forEachInstrDeep,
  type IrBlock,
  type IrFunction,
  type IrInstr,
  type IrValueId,
} from "../core/nodes.js";
import { stateUpdates, terminatorUses } from "./async-plan-graph.js";
import { stateSlotsOf } from "./effects.js";
import { ByValue } from "./by-value.js";
import type { PackedFunction } from "../packed/packed-function.js";
import { readingOf } from "../packed/reading.js";
import { rememberedByFunction } from "./function-answers.js";

/** How often each value is used, by the states of a suspended function too. */
export function useCountsIn(packed: PackedFunction): Uint32Array {
  // Some values occur only in the states, which are no part of the columns.
  const counts = new Uint32Array(Math.max(packed.valueRange, packed.valueCount));
  const count = (value: IrValueId): unknown => counts[value]!++;
  packed.forEachInstruction((instr) => packed.forEachOperand(instr, count));
  packed.forEachTerminatorUse(count);
  forEachStateUse(packed.fn, count);
  return counts;
}

export const useCountsOf = (fn: IrFunction): Uint32Array => useCountsIn(readingOf(fn));

/** Calls `count` with each use of a value in the states of a suspended function. */
export function forEachStateUse(fn: IrFunction, count: (value: IrValueId) => void): void {
  for (const state of fn.asyncPlan?.states ?? []) {
    for (const root of state.body) forEachInstrDeep(root, (instr) => directUses(instr).forEach(count));
    for (const { value } of stateUpdates(state)) count(value);
    terminatorUses(state.terminator).forEach(count);
    if (state.terminator.kind === "suspend") state.terminator.live.forEach(count);
  }
}

export interface SlotUses {
  readonly reads: readonly IrValueId[];
  /** Absent for a slot that is no f64, or that an instruction keeps its own state in. */
  readonly writes?: readonly IrValueId[];
}

export interface FunctionUses {
  readonly users: ReadonlyMap<IrValueId, readonly IrInstr[]>;
  readonly slots: ReadonlyMap<number, SlotUses>;
  /** What a block hands on as an f64, to its successor or to the caller. */
  readonly passedOn: ReadonlySet<IrValueId>;
}

/** Where `fn` uses its values and its slots. */
export const usesOf = rememberedByFunction((fn): FunctionUses => {
  const packed = readingOf(fn);
  const users = new ByValue<IrInstr[]>(packed.valueRange);
  const reads = new Map<number, IrValueId[]>();
  const writes = new Map<number, IrValueId[]>();
  const state = new Set((fn.slots ?? []).flatMap((slot) => slot.stringBuilder?.presize?.boundSlot ?? []));
  packed.forEachInstruction((place) => {
    const instr = packed.sources[place]!;
    packed.forEachOperand(place, (use) => addTo(users, use, instr));
    for (const slot of stateSlotsOf(instr)) state.add(slot);
    if (instr.kind === "slot.read") addTo(reads, instr.slotIndex, instr.result!);
    else if (instr.kind === "slot.write") addTo(writes, instr.slotIndex, instr.value);
  });
  const slots = new Map<number, SlotUses>();
  for (const { index, type } of fn.slots ?? []) {
    const isPlain = type.kind === "f64" && !state.has(index);
    slots.set(index, { reads: reads.get(index) ?? [], writes: isPlain ? (writes.get(index) ?? []) : undefined });
  }
  return { users, slots, passedOn: passedOnBy(fn.blocks) };
});

interface Lists<Key, Item> {
  get(key: Key): Item[] | undefined;
  set(key: Key, list: Item[]): unknown;
}

function addTo<Key, Item>(lists: Lists<Key, Item>, key: Key, item: Item): void {
  const list = lists.get(key);
  if (list) list.push(item);
  else lists.set(key, [item]);
}

/** What the terminators of `blocks` use. */
export const passedOnBy = (blocks: readonly IrBlock[]): ReadonlySet<IrValueId> =>
  new Set(blocks.flatMap((block) => collectTerminatorUses(block)));
