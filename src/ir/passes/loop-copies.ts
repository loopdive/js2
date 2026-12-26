// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a pass needs to run a loop in two copies (#9659): the copy itself, and variables that only one of them uses. */
import type { AllocSiteRegistry } from "../alloc-registry.js";
import type { LoopVariable } from "../analysis/loop-variables.js";
import { labelOf, relabelled } from "../core/labels.js";
import { forEachBodyInstruction, sizeOf } from "../core/node-questions.js";
import {
  collectTerminatorUses,
  directUses,
  forEachInstrDeep,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrLabelId,
  type IrSlotDef,
  type IrValueId,
} from "../core/nodes.js";
import { forkAllocInInstr } from "./alloc-discipline.js";
import { renameDirectOperands } from "./inline-small.js";
import type { NewValues } from "./new-values.js";
import { rewriteBuffer } from "./rewriting.js";

/** `loop` once more, with values, labels and allocations of its own. A jump out of it still finds its target. */
export function copyOf(
  loop: IrInstr,
  values: NewValues,
  labelOffset: number,
  allocations: AllocSiteRegistry | undefined,
): IrInstr {
  const own = labelsIn(loop);
  const names = new Map<IrValueId, IrValueId>();
  const copy = (instr: IrInstr): IrInstr => {
    const nested = mapNestedBuffers(instr, (buffer) => buffer.map(copy));
    const renamed = forkAllocInInstr(renameDirectOperands(nested, names), allocations);
    const placed = own.has(labelOf(instr)) ? relabelled(renamed, labelOffset) : renamed;
    if (instr.result === null) return placed;
    const result = values.next();
    names.set(instr.result, result);
    return { ...placed, result };
  };
  return copy(loop);
}

/**
 * `loop` with slots of its own for `variables`, which it adds to `slots`. What one of them holds comes in in front of the
 * loop, and goes out at each end of it.
 */
export function withOwnVariables(
  loop: IrInstr,
  variables: ReadonlyMap<number, LoopVariable>,
  slots: IrSlotDef[],
  values: NewValues,
): readonly IrInstr[] {
  const ownOf = new Map<number, number>();
  for (const slot of variables.keys()) {
    ownOf.set(slot, slots.length);
    slots.push({ ...slots[slot]!, index: slots.length });
  }
  const move = (from: number, to: number, out: IrInstr[]): void => {
    const value = values.number({ kind: "slot.read", slotIndex: from }, loop, out);
    out.push({ kind: "slot.write", slotIndex: to, value, result: null, resultType: null, site: loop.site });
  };
  const moveOut = (out: IrInstr[]): void => {
    for (const [slot, { goesOut }] of variables) if (goesOut) move(ownOf.get(slot)!, slot, out);
  };
  const own = labelsIn(loop);
  const out: IrInstr[] = [];
  for (const [slot, { comesIn }] of variables) if (comesIn) move(slot, ownOf.get(slot)!, out);
  out.push(
    ...rewriteBuffer([loop], (instr, rewritten) => {
      if (instr.kind === "br.label" && !own.has(instr.label)) moveOut(rewritten);
      const slot = instr.kind === "slot.read" || instr.kind === "slot.write" ? ownOf.get(instr.slotIndex) : undefined;
      rewritten.push(slot === undefined ? instr : ({ ...instr, slotIndex: slot } as IrInstr));
    }),
  );
  moveOut(out);
  return out;
}

/**
 * Whether `fn` uses a value of `loop` outside of it, which a copy would not define. The condition runs in any case, so code
 * behind the loop may read what it computed. `moved` leaves the loop.
 */
export function isUsedOutside(loop: IrInstr, fn: IrFunction, moved: ReadonlySet<IrInstr>): boolean {
  const inside = new Set<IrInstr>();
  const defined = new Set<IrValueId>();
  forEachInstrDeep(loop, (instr) => {
    inside.add(instr);
    if (instr.result !== null && !moved.has(instr)) defined.add(instr.result);
  });
  const isDefined = (value: IrValueId): boolean => defined.has(value);
  let isUsed = fn.blocks.some((block) => collectTerminatorUses(block).some(isDefined));
  forEachBodyInstruction(fn, (instr) => (isUsed ||= !inside.has(instr) && directUses(instr).some(isDefined)));
  return isUsed;
}

/** Whether a way out of `loop` passes a `finally` in it, which may still write a variable. */
export function leavesThroughFinally(loop: IrInstr): boolean {
  const own = labelsIn(loop);
  const jumpsOut = (instr: IrInstr): boolean => instr.kind === "br.label" && !own.has(instr.label);
  return sizeOf(loop, ({ kind }) => kind === "try") > 0 && sizeOf(loop, jumpsOut) > 0;
}

/** The labels that `root` sets. */
function labelsIn(root: IrInstr): ReadonlySet<IrLabelId | undefined> {
  const labels = new Set<IrLabelId | undefined>();
  forEachInstrDeep(root, (instr) => {
    if (instr.kind !== "br.label") labels.add(labelOf(instr));
  });
  labels.delete(undefined);
  return labels;
}
