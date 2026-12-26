// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8394) A `for` over an `i32` counter that starts at a constant and that only its update steps, by a positive one. */
import {
  collectUses,
  forEachInstrDeep,
  type IrInstr,
  type IrInstrForLoop,
  type IrInstrSlotWrite,
  type IrValueId,
} from "../core/nodes.js";
import type { SlotFacts } from "./affine-index.js";
import type { SlotDef } from "./slot-ssa.js";

export interface CountedLoop {
  readonly slot: number;
  /** What a read of the counter sees in the condition, in the body, and after the loop. */
  readonly header: SlotDef;
  readonly step: number;
  readonly first: number;
  /** The greatest value the condition accepts, when it is a constant; otherwise the bound is a vector's length. */
  readonly last: number | undefined;
}

export function countedLoopOf(loop: IrInstrForLoop, { defs, ssa }: SlotFacts): CountedLoop | undefined {
  const constant = (value: IrValueId): number | undefined => {
    const def = defs.get(value);
    return def?.kind === "const" && def.value.kind === "i32" ? def.value.value : undefined;
  };
  const compare = defs.get(loop.condValue);
  if (compare?.kind !== "binary") return undefined;
  const read = defs.get(compare.lhs);
  const header = ssa.reaching.get(compare.lhs);
  if (read?.kind !== "slot.read" || header?.kind !== "merge" || header.loop !== loop) return undefined;

  const bound = constant(compare.rhs);
  const belowConstant = bound !== undefined && (compare.op === "i32.lt_s" || compare.op === "i32.le_s");
  // `narrowIntegers` made the f64 that `vec.len` answers an i32, by a conversion or in `vec.len` itself.
  const converted = defs.get(compare.rhs);
  const length =
    converted?.kind === "unary" && converted.op === "i32.trunc_sat_f64_s" ? defs.get(converted.rand) : converted;
  const isLength = length?.kind === "vec.len";
  if (!belowConstant && !(compare.op === "i32.lt_s" && isLength)) return undefined;

  const writes: IrInstrSlotWrite[] = [];
  forEachInstrDeep(loop, (instr) => {
    if (instr.kind === "slot.write" && instr.slotIndex === read.slotIndex) writes.push(instr);
  });
  const next = writes.length === 1 && loop.update.includes(writes[0]!) ? defs.get(writes[0]!.value) : undefined;
  if (next?.kind !== "binary" || next.op !== "i32.add" || ssa.reaching.get(next.lhs) !== header) return undefined;
  const step = constant(next.rhs);
  const before = header.inputs[0]!;
  const first = before.kind === "write" ? constant(before.write.value) : undefined;
  if (step === undefined || step <= 0 || first === undefined) return undefined;

  return {
    slot: read.slotIndex,
    header,
    step,
    first,
    last: belowConstant ? (compare.op === "i32.lt_s" ? bound - 1 : bound) : undefined,
  };
}

/** The counter reaches a full group, and counting one group past the start or the bound does not wrap. */
export function hasFullGroup({ first, last, step }: CountedLoop, copies: number): boolean {
  const group = copies * step;
  // The bound is a length: an array of nearly 2^31 numbers would take 16 GB.
  if (last === undefined) return group < 2 ** 16 && first + group < 2 ** 31;
  return last + group < 2 ** 31 && first + group - step <= last;
}

/** What only counts may do. A read of an element stays out: the body may store it. */
export const COUNTING: ReadonlySet<IrInstr["kind"]> = new Set<IrInstr["kind"]>([
  "const",
  "unary",
  "binary",
  "select",
  "slot.read",
  "vec.len",
]);

/** The condition and the update, which run once for a whole group, do nothing but step the counter and `compute`. */
export function onlyCounts(
  { cond, update }: IrInstrForLoop,
  { slot }: CountedLoop,
  compute: ReadonlySet<IrInstr["kind"]> = COUNTING,
): boolean {
  return [...cond, ...update].every((instr) =>
    instr.kind === "slot.write" ? instr.slotIndex === slot : compute.has(instr.kind),
  );
}

/** The condition computes for the last iteration of a group what the others would need of their own. */
export function usesTest({ cond, body }: IrInstrForLoop, varies: (instr: IrInstr) => boolean = () => true): boolean {
  const tested = new Set(cond.filter(varies).map((instr) => instr.result));
  return body.some((instr) => collectUses(instr, { deep: true }).some((value) => tested.has(value)));
}

export function slotsWrittenIn(loop: IrInstrForLoop): ReadonlySet<number> {
  const written = new Set<number>();
  forEachInstrDeep(loop, (instr) => {
    if (instr.kind === "slot.write") written.add(instr.slotIndex);
  });
  return written;
}
