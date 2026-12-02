// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Which `f64` slots are loop counters that always hold an int32 (#7683).
//
// The proof is one invariant per slot, "the slot always holds an integer in
// int32 range", checked write by write on the IR:
//
//   - an initial write stores an integer constant in range (and not `-0`,
//     which int32 cannot represent);
//   - a step write stores `read ± c`, where the loop's own condition bounded
//     that same read in the same iteration, so the sum stays in range.
//
// "The same read" is what the SSA view provides: the step's operand and the
// condition's operand both have the loop's header merge as reaching
// definition, so no write lies between the header and either of them.
//
// A slot with a write that is neither is not a counter. A bound that is not
// provable (`i <= n` with `n` a parameter) is left to guarded speculation.

import { forEachInstrDeep, type IrFunction, type IrInstr, type IrInstrSlotWrite, type IrValueId } from "../nodes.js";
import { slotsMaintainedBy, type IrLoop, type SlotDef, type SlotSsa } from "./slot-ssa.js";

const I32_MIN = -2147483648;
const I32_MAX = 2147483647;

export interface CounterStep {
  /** The `slot.read` result the step adds to. */
  readonly read: IrValueId;
  /** Signed integer added per step. */
  readonly delta: number;
}

/** How each write of a proven counter slot is to be read: an initial constant or a step. */
export type CounterWrites = ReadonlyMap<IrInstrSlotWrite, number | CounterStep>;

/** Proven counter slots of `fn`, keyed by slot index. A slot with no step is not listed. */
export function countersOf(fn: IrFunction, ssa: SlotSsa): ReadonlyMap<number, CounterWrites> {
  const defs = new Map<IrValueId, IrInstr>();
  const writes = new Map<number, IrInstrSlotWrite[]>();
  const maintained = new Set<number>((fn.slots ?? []).flatMap((slot) => slot.stringBuilder?.presize?.boundSlot ?? []));
  for (const instr of fn.blocks[0]!.instrs) {
    forEachInstrDeep(instr, (nested) => {
      if (nested.result !== null) defs.set(nested.result, nested);
      if (nested.kind === "slot.write") {
        const list = writes.get(nested.slotIndex);
        if (list) list.push(nested);
        else writes.set(nested.slotIndex, [nested]);
      } else for (const slot of slotsMaintainedBy(nested)) maintained.add(slot);
    });
  }

  const counters = new Map<number, CounterWrites>();
  for (const slot of fn.slots ?? []) {
    if (slot.type.kind !== "f64" || maintained.has(slot.index)) continue;
    const proven = new Map<IrInstrSlotWrite, number | CounterStep>();
    for (const write of writes.get(slot.index) ?? []) {
      const role = int32Constant(defs.get(write.value)) ?? stepOf(write, defs, ssa);
      if (role === undefined) break;
      proven.set(write, role);
    }
    if (
      proven.size === writes.get(slot.index)?.length &&
      [...proven.values()].some((role) => typeof role !== "number")
    ) {
      counters.set(slot.index, proven);
    }
  }
  return counters;
}

/** The integer an `f64` constant holds, when it is one int32 can represent. */
export function int32Constant(def: IrInstr | undefined): number | undefined {
  if (def?.kind !== "const" || def.value.kind !== "f64") return undefined;
  const value = def.value.value;
  return Number.isInteger(value) && value >= I32_MIN && value <= I32_MAX && !Object.is(value, -0) ? value : undefined;
}

function stepOf(write: IrInstrSlotWrite, defs: ReadonlyMap<IrValueId, IrInstr>, ssa: SlotSsa): CounterStep | undefined {
  const sum = defs.get(write.value);
  if (sum?.kind !== "binary" || (sum.op !== "f64.add" && sum.op !== "f64.sub")) return undefined;
  const constant = int32Constant(defs.get(sum.rhs));
  if (constant === undefined || constant === 0 || !readsSlot(defs.get(sum.lhs), write.slotIndex)) return undefined;
  const delta = sum.op === "f64.add" ? constant : -constant;
  const header = ssa.reaching.get(sum.lhs);
  if (header?.kind !== "merge" || !header.loop || !runsUnderCondition(header.loop, write)) return undefined;
  return conditionBounds(header.loop, header, delta, defs, ssa) ? { read: sum.lhs, delta } : undefined;
}

/**
 * Whether `write` is in the part of `loop` that only runs after the condition held. A read after the loop also
 * reaches the header merge, but there the condition has just failed.
 */
function runsUnderCondition(loop: IrLoop, write: IrInstrSlotWrite): boolean {
  let found = false;
  for (const instr of loop.kind === "for.loop" ? [...loop.body, ...loop.update] : loop.body) {
    forEachInstrDeep(instr, (nested) => {
      found ||= nested === write;
    });
  }
  return found;
}

function readsSlot(def: IrInstr | undefined, slot: number): boolean {
  return def?.kind === "slot.read" && def.slotIndex === slot;
}

/** Whether `loop`'s condition keeps `header value + delta` inside int32 whenever the body runs. */
function conditionBounds(
  loop: IrLoop,
  header: SlotDef,
  delta: number,
  defs: ReadonlyMap<IrValueId, IrInstr>,
  ssa: SlotSsa,
): boolean {
  if (loop.kind === "while.loop" && loop.postCond) return false;
  const compare = loop.cond.find((instr) => instr.result === loop.condValue);
  if (compare?.kind !== "binary") return false;
  const counterOnLeft = ssa.reaching.get(compare.lhs) === header;
  if (!counterOnLeft && ssa.reaching.get(compare.rhs) !== header) return false;
  const relation = counterOnLeft ? compare.op : MIRRORED[compare.op];
  const bound = defs.get(counterOnLeft ? compare.rhs : compare.lhs);
  // `counter < length`: a length is an integer no larger than I32_MAX.
  if (bound?.kind === "vec.len" || bound?.kind === "string.len") return relation === "f64.lt" && delta === 1;
  if (bound?.kind !== "const" || bound.value.kind !== "f64" || !Number.isFinite(bound.value.value)) return false;
  const limit = bound.value.value;
  switch (relation) {
    case "f64.lt":
      return delta > 0 && Math.ceil(limit) - 1 + delta <= I32_MAX;
    case "f64.le":
      return delta > 0 && Math.floor(limit) + delta <= I32_MAX;
    case "f64.gt":
      return delta < 0 && Math.floor(limit) + 1 + delta >= I32_MIN;
    case "f64.ge":
      return delta < 0 && Math.ceil(limit) + delta >= I32_MIN;
    default:
      return false;
  }
}

/** The relation as seen from the right operand: `a < b` is `b > a`. */
const MIRRORED: Partial<Record<string, string>> = {
  "f64.lt": "f64.gt",
  "f64.le": "f64.ge",
  "f64.gt": "f64.lt",
  "f64.ge": "f64.le",
};
