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
import { rememberedByFunction } from "./function-answers.js";

/** How often each value is used. */
export function useCountsOf(fn: IrFunction): Map<IrValueId, number> {
  const counts = new Map<IrValueId, number>();
  const count = (value: IrValueId): unknown => counts.set(value, (counts.get(value) ?? 0) + 1);
  for (const block of fn.blocks) {
    for (const root of block.instrs) forEachInstrDeep(root, (instr) => directUses(instr).forEach(count));
    collectTerminatorUses(block).forEach(count);
  }
  forEachStateUse(fn, count);
  return counts;
}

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
  const users = new Map<IrValueId, IrInstr[]>();
  const reads = new Map<number, IrValueId[]>();
  const writes = new Map<number, IrValueId[]>();
  const state = new Set((fn.slots ?? []).flatMap((slot) => slot.stringBuilder?.presize?.boundSlot ?? []));
  const add = <K, V>(lists: Map<K, V[]>, key: K, value: V): void => {
    const list = lists.get(key);
    if (list) list.push(value);
    else lists.set(key, [value]);
  };
  for (const { instrs } of fn.blocks) {
    for (const instr of instrs) {
      forEachInstrDeep(instr, (nested) => {
        for (const use of directUses(nested)) add(users, use, nested);
        for (const slot of stateSlotsOf(nested)) state.add(slot);
        if (nested.kind === "slot.read") add(reads, nested.slotIndex, nested.result!);
        else if (nested.kind === "slot.write") add(writes, nested.slotIndex, nested.value);
      });
    }
  }
  const slots = new Map<number, SlotUses>();
  for (const { index, type } of fn.slots ?? []) {
    const isPlain = type.kind === "f64" && !state.has(index);
    slots.set(index, { reads: reads.get(index) ?? [], writes: isPlain ? (writes.get(index) ?? []) : undefined });
  }
  return { users, slots, passedOn: passedOnBy(fn.blocks) };
});

/** What the terminators of `blocks` use. */
export const passedOnBy = (blocks: readonly IrBlock[]): ReadonlySet<IrValueId> =>
  new Set(blocks.flatMap((block) => collectTerminatorUses(block)));
