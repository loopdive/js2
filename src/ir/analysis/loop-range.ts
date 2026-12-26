// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9566) A loop that counts an `i32` slot up to a bound which the running program knows: `while (y < height) { …; y++; }`.
 * `counted-loop.ts` answers more about loops whose start and bound the compiler knows.
 */
import { forEachInstrDeep, type IrInstr, type IrInstrSlotWrite, type IrValueId } from "../core/nodes.js";
import type { SlotFacts } from "./affine-index.js";
import type { IrLoop, SlotDef } from "./slot-ssa.js";

export interface LoopRange {
  readonly slot: number;
  /** What a read of the counter sees in a pass before the counter steps. */
  readonly header: SlotDef;
  /** What the counter starts with. */
  readonly first: SlotDef;
  readonly bound: IrValueId;
  /** Whether the pass at the bound still runs. */
  readonly inclusive: boolean;
  readonly step: number;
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

/** What answers the same wherever it runs in a loop that calls nothing and writes no global. */
export const REPEATABLE: ReadonlySet<IrInstr["kind"]> = new Set<IrInstr["kind"]>([...COUNTING, "global.get"]);

const COMPARISONS: ReadonlyMap<string, boolean> = new Map([
  ["i32.lt_s", false],
  ["f64.lt", false],
  ["i32.le_s", true],
  ["f64.le", true],
]);

export function loopRangeOf(loop: IrLoop, { defs, ssa }: SlotFacts): LoopRange | undefined {
  if (loop.kind === "while.loop" && loop.postCond) return undefined;
  const test = defs.get(loop.condValue);
  const inclusive = test?.kind === "binary" ? COMPARISONS.get(test.op) : undefined;
  if (test?.kind !== "binary" || inclusive === undefined) return undefined;
  const converted = defs.get(test.lhs);
  const counter = converted?.kind === "unary" && converted.op === "f64.convert_i32_s" ? converted.rand : test.lhs;
  const read = defs.get(counter);
  const header = ssa.reaching.get(counter);
  if (read?.kind !== "slot.read" || header?.kind !== "merge" || header.loop !== loop) return undefined;

  const { slotIndex: slot } = read;
  const writes: IrInstrSlotWrite[] = [];
  forEachInstrDeep(loop, (instr) => {
    if (instr.kind === "slot.write" && instr.slotIndex === slot) writes.push(instr);
  });
  const [stepping] = writes;
  const passes = loop.kind === "for.loop" ? loop.update : loop.body;
  if (writes.length !== 1 || !passes.includes(stepping!) || skipsItsEnd(loop)) return undefined;
  const next = defs.get(stepping!.value);
  if (next?.kind !== "binary" || next.op !== "i32.add" || ssa.reaching.get(next.lhs) !== header) return undefined;
  const by = defs.get(next.rhs);
  const step = by?.kind === "const" && by.value.kind === "i32" ? by.value.value : 0;
  return step > 0 ? { slot, header, first: header.inputs[0]!, bound: test.rhs, inclusive, step } : undefined;
}

/** Beside its body, the loop does nothing but step the counter in `slot`, compare it and `compute`. */
export function onlyCounts(
  loop: IrLoop,
  { slot }: { readonly slot: number },
  compute: ReadonlySet<IrInstr["kind"]> = COUNTING,
): boolean {
  const besides = loop.kind === "for.loop" ? [...loop.cond, ...loop.update] : loop.cond;
  return besides.every((instr) => (instr.kind === "slot.write" ? instr.slotIndex === slot : compute.has(instr.kind)));
}

/** `continue` in a `while` leaves out what stands behind it, which may be the step. */
function skipsItsEnd(loop: IrLoop): boolean {
  let skips = false;
  forEachInstrDeep(loop, (instr: IrInstr) => {
    skips ||=
      loop.kind === "while.loop" &&
      instr.kind === "br.label" &&
      instr.mode === "continue" &&
      instr.label === loop.loopLabel;
  });
  return skips;
}
