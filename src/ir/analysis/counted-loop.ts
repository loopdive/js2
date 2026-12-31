// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8394) A `for` over an `i32` counter that starts at a constant and that only its update steps, by a positive one. */
import { collectUses, forEachInstrDeep, type IrInstr, type IrInstrForLoop, type IrValueId } from "../core/nodes.js";
import type { SlotFacts } from "./affine-index.js";
import { loopRangeOf } from "./loop-range.js";
import type { SlotDef } from "./slot-ssa.js";

export interface CountedLoop {
  readonly slot: number;
  /** What a read of the counter sees in the condition, in the body, and after the loop. */
  readonly header: SlotDef;
  readonly step: number;
  /** (#9566) A loop that starts where its function is told to has the least such number here. */
  readonly first: number;
  /**
   * The greatest value the condition accepts, when it is a constant; otherwise the bound is a vector's length, what the
   * function is told, or (#10685) what a check in front of the loop has found to be far enough below 2^31.
   */
  readonly last: number | undefined;
  /** (#9566) No iteration reads or stores an element that another one stores. */
  readonly isDivided?: true;
}

export function countedLoopOf(loop: IrInstrForLoop, facts: SlotFacts): CountedLoop | undefined {
  const range = loopRangeOf(loop, facts);
  if (!range) return undefined;
  const { slot, header, step, inclusive } = range;
  const { from, to } = facts.passes ?? {};
  if (to !== undefined && range.bound === to && range.first.kind === "write" && range.first.write.value === from)
    return { slot, header, step, first: 0, last: undefined, isDivided: true };
  const constant = (value: IrValueId): number | undefined => {
    const def = facts.defs.get(value);
    return def?.kind === "const" && def.value.kind === "i32" ? def.value.value : undefined;
  };
  const bound = constant(range.bound);
  // `narrowIntegers` made the f64 that `vec.len` answers an i32, by a conversion or in `vec.len` itself.
  const converted = facts.defs.get(range.bound);
  const length =
    converted?.kind === "unary" && converted.op === "i32.trunc_sat_f64_s" ? facts.defs.get(converted.rand) : converted;
  if (bound === undefined && !loop.isChecked && (inclusive || length?.kind !== "vec.len")) return undefined;
  const first = range.first.kind === "write" ? constant(range.first.write.value) : undefined;
  if (first === undefined) return undefined;
  return { slot, header, step, first, last: bound === undefined || inclusive ? bound : bound - 1 };
}

/** The counter reaches a full group, and counting one group past the start or the bound does not wrap. */
export function hasFullGroup({ first, last, step }: CountedLoop, copies: number): boolean {
  const group = copies * step;
  // The bound is a length, and an array of nearly 2^31 numbers would take 16 GB, or a check has asked for as much.
  if (last === undefined) return group < 2 ** 16 && first + group < 2 ** 31;
  return last + group < 2 ** 31 && first + group - step <= last;
}

/** The condition computes for the last iteration of a group what the others would need of their own. */
export function usesTest({ cond, body }: IrInstrForLoop, varies: (instr: IrInstr) => boolean): boolean {
  const tested = new Set(cond.filter(varies).map((instr) => instr.result));
  return body.some((instr) => collectUses(instr, { deep: true }).some((value) => tested.has(value)));
}
