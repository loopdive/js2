// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Which `f64` slots are loop counters that always hold an int32 (#7683).
//
// The proof is one invariant per slot, "the slot always holds an integer in
// int32 range", checked write by write on the IR:
//
//   - an initial write stores an integer constant in range (and not `-0`,
//     which int32 cannot represent);
//   - a step write stores `read + c` or `read - c`, where the loop's own
//     condition bounded that same read in the same iteration, so the sum
//     stays in range.
//
// "The same read" is what the SSA view provides: the step's operand and the
// condition's operand both have the loop's header merge as reaching
// definition, so no write lies between the header and either of them.
//
// A slot with a write that is neither is not a counter. A bound that is not
// provable (`i <= n` with `n` a parameter) is left to guarded speculation.

import {
  forEachInstrDeep,
  type IrBinop,
  type IrFunction,
  type IrInstr,
  type IrInstrSlotWrite,
  type IrValueId,
} from "../core/nodes.js";
import { stateSlotsOf } from "./effects.js";
import type { IrLoop, SlotDef, SlotSsa } from "./slot-ssa.js";

const I32_MIN = -2147483648;
const I32_MAX = 2147483647;

export type IrDefinitions = ReadonlyMap<IrValueId, IrInstr>;

/** The instruction defining each value of a single-block function, nested buffers included. */
export function definitionsOf(fn: IrFunction): IrDefinitions {
  const defs = new Map<IrValueId, IrInstr>();
  for (const instr of fn.blocks[0]!.instrs) {
    forEachInstrDeep(instr, (nested) => {
      if (nested.result !== null) defs.set(nested.result, nested);
    });
  }
  return defs;
}

/** How each write of a proven counter slot is to be read: the initial constant, or a step. */
export type CounterWrite = { readonly initial: number } | { readonly read: IrValueId; readonly delta: number };

/**
 * Proven counter slots of `fn`, keyed by slot index, with the role of each of their writes. `ssa` and `defs` are
 * those of `fn`. A slot that is only ever assigned constants is not listed: storing it as `i32` gains nothing.
 */
export function countersOf(
  fn: IrFunction,
  ssa: SlotSsa,
  defs: IrDefinitions,
): ReadonlyMap<number, ReadonlyMap<IrInstrSlotWrite, CounterWrite>> {
  const writes = new Map<number, IrInstrSlotWrite[]>();
  const stateSlots = new Set<number>((fn.slots ?? []).flatMap((slot) => slot.stringBuilder?.presize?.boundSlot ?? []));
  for (const instr of fn.blocks[0]!.instrs) {
    forEachInstrDeep(instr, (nested) => {
      for (const slot of stateSlotsOf(nested)) stateSlots.add(slot);
      if (nested.kind !== "slot.write") return;
      const list = writes.get(nested.slotIndex);
      if (list) list.push(nested);
      else writes.set(nested.slotIndex, [nested]);
    });
  }

  const counters = new Map<number, ReadonlyMap<IrInstrSlotWrite, CounterWrite>>();
  for (const [slot, slotWrites] of writes) {
    if (fn.slots![slot]!.type.kind !== "f64" || stateSlots.has(slot)) continue;
    const roles = slotWrites.map((write) => initialOf(defs.get(write.value)) ?? stepOf(write, defs, ssa));
    if (roles.every((role) => role !== undefined) && roles.some((role) => "delta" in role)) {
      counters.set(slot, new Map(slotWrites.map((write, index) => [write, roles[index]!])));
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

function initialOf(def: IrInstr | undefined): CounterWrite | undefined {
  const initial = int32Constant(def);
  return initial === undefined ? undefined : { initial };
}

function stepOf(write: IrInstrSlotWrite, defs: IrDefinitions, ssa: SlotSsa): CounterWrite | undefined {
  const sum = defs.get(write.value);
  if (sum?.kind !== "binary" || (sum.op !== "f64.add" && sum.op !== "f64.sub")) return undefined;
  const operand = defs.get(sum.lhs);
  const constant = int32Constant(defs.get(sum.rhs));
  if (operand?.kind !== "slot.read" || operand.slotIndex !== write.slotIndex || !constant) return undefined;
  const delta = sum.op === "f64.add" ? constant : -constant;
  const reaching = ssa.reaching.get(sum.lhs);
  if (delta > I32_MAX || reaching?.kind !== "merge" || !reaching.loop) return undefined;
  const bounded =
    runsUnderCondition(reaching.loop, write) && conditionBounds(reaching.loop, reaching, delta, defs, ssa);
  return bounded ? { read: sum.lhs, delta } : undefined;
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

/** Whether `loop`'s condition keeps `header value + delta` inside int32 whenever the body runs. */
function conditionBounds(loop: IrLoop, header: SlotDef, delta: number, defs: IrDefinitions, ssa: SlotSsa): boolean {
  if (loop.kind === "while.loop" && loop.postCond) return false;
  const compare = loop.cond.find((instr) => instr.result === loop.condValue);
  if (compare?.kind !== "binary") return false;
  const counterOnLeft = ssa.reaching.get(compare.lhs) === header;
  if (!counterOnLeft && ssa.reaching.get(compare.rhs) !== header) return false;
  const bound = counterBoundOf(defs.get(counterOnLeft ? compare.rhs : compare.lhs));
  return bound !== undefined && boundKeepsInt32(compare.op, counterOnLeft, bound, delta);
}

function counterBoundOf(def: IrInstr | undefined): CounterBound | undefined {
  if (def?.kind === "vec.len" || def?.kind === "string.len") return "length";
  return def?.kind === "const" && def.value.kind === "f64" ? def.value.value : undefined;
}

/** A counter's bound: a number, or the length of a string or a vector. */
export type CounterBound = number | "length";

/**
 * Whether a counter that steps by `delta` while `counter <compare> bound` holds (`bound <compare> counter` when the
 * counter is the right operand) stays inside int32 after its last step. The one bound rule: `conditionBounds` asks it
 * on the IR, and the Prepared front end on the syntax, before the IR exists (`provenI32Counters`, #8018).
 */
export function boundKeepsInt32(compare: IrBinop, counterOnLeft: boolean, bound: CounterBound, delta: number): boolean {
  const relation = counterOnLeft ? compare : MIRRORED[compare];
  // `counter < length`: a length is an integer no larger than I32_MAX.
  if (bound === "length") return relation === "f64.lt" && delta === 1;
  if (!Number.isFinite(bound)) return false;
  switch (relation) {
    case "f64.lt":
      return delta > 0 && Math.ceil(bound) - 1 + delta <= I32_MAX;
    case "f64.le":
      return delta > 0 && Math.floor(bound) + delta <= I32_MAX;
    case "f64.gt":
      return delta < 0 && Math.floor(bound) + 1 + delta >= I32_MIN;
    case "f64.ge":
      return delta < 0 && Math.ceil(bound) + delta >= I32_MIN;
    default:
      return false;
  }
}

/** The relation as seen from the right operand: `a < b` is `b > a`. */
const MIRRORED: Partial<Record<IrBinop, IrBinop>> = {
  "f64.lt": "f64.gt",
  "f64.le": "f64.ge",
  "f64.gt": "f64.lt",
  "f64.ge": "f64.le",
};
