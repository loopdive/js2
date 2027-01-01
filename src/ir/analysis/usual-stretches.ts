// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10997) Which stretches of code get a copy for the usual case.
 *
 *     swap(i, j) { const held = this.v[i]; this.v[i] = this.v[j]; this.v[j] = held; }
 *
 * Each read and each store asks whether the array has the element, and the code goes on the same way behind the rare arm,
 * which may have run anything. So the next one asks for the array, its length and the index again, and a number that came
 * from the vector is tested when it goes back. A copy that is left at the first rare arm knows all that from its first tests.
 */
import {
  directUses,
  forEachInstrDeep,
  type IrFunction,
  type IrInstr,
  type IrValueId,
  nestedBuffers,
} from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import { usersIn } from "../packed/reading.js";
import { type WrittenSlots, writtenSlots } from "./carried-slots.js";
import { effectsOf, type IrEffects, touchesNothing } from "./effects.js";
import { readsOutside, valuesReadOutside } from "./loop-copies.js";
import { hidesSlotUses } from "./slot-ssa.js";
import { hasRareArm, meetsRareArm, usualParts, usualSteps } from "./usual-arms.js";
import { irValueTypes } from "./value-types.js";
import { WorkBehindTests } from "./work-behind-tests.js";

/** Behind one rare arm alone there is nothing that the copy would not ask again. */
const FEWEST_MEETINGS = 2;

type SlotType = Extract<IrType, { kind: "val" }>;

export interface UsualStretch extends WrittenSlots {
  readonly instrs: readonly IrInstr[];
  /** What the stretch does behind its last test. */
  readonly behindTests: ReadonlySet<IrInstr>;
  /** What the code behind it uses, by type. */
  readonly results: ReadonlyMap<IrValueId, SlotType>;
  /** What the code behind it uses too, but no slot can hold. It touches nothing, so it is computed again there. */
  readonly again: readonly IrInstr[];
  /** The number of instructions of the copy. */
  readonly size: number;
}

/** Answers for the buffers of `fn`, or nothing where it touches slots that it does not name. */
export function usualStretchesIn(
  fn: IrFunction,
): ((buffer: readonly IrInstr[]) => readonly UsualStretch[]) | undefined {
  if (fn.asyncPlan || hidesSlotUses(fn)) return undefined;
  const effects = new Map<IrInstr, IrEffects>();
  return (buffer) => {
    const found: UsualStretch[] = [];
    for (let at = 0; at < buffer.length; ) {
      const work = new WorkBehindTests(effects);
      let end = at;
      while (end < buffer.length && work.takes(buffer[end]!)) end++;
      const stretch = stretchOf(fn, buffer.slice(at, end), work.behind);
      if (stretch) found.push(stretch);
      // What ends a stretch may begin the next one.
      at = end === at ? at + 1 : end;
    }
    return found;
  };
}

/** What is worth a copy of `run`, which does `behindTests` behind its last test. */
function stretchOf(
  fn: IrFunction,
  run: readonly IrInstr[],
  behindTests: ReadonlySet<IrInstr>,
): UsualStretch | undefined {
  if (usualSteps(run).filter((step) => hasRareArm(step) && meetsRareArm(step)).length < FEWEST_MEETINGS)
    return undefined;
  const { instrs, inside } = trimmed(fn, run, behindTests);
  const used = usedBehind(fn, instrs, inside);
  const { kept, inArms } = writtenSlots(
    instrs,
    irValueTypes(fn),
    (slot) => [...usersIn(fn).reads.of(slot)] as IrValueId[],
  );
  if (!used || [...kept.keys()].some((slot) => fn.slots![slot]!.stringBuilder)) return undefined;
  return { ...used, instrs, behindTests, kept, inArms, size: usualParts(instrs).length };
}

/** What the code behind `instrs` uses of them. Nothing where some of it can neither be in a slot nor be computed again. */
function usedBehind(
  fn: IrFunction,
  instrs: readonly IrInstr[],
  inside: ReadonlySet<IrInstr>,
): Pick<UsualStretch, "results" | "again"> | undefined {
  const types = irValueTypes(fn);
  const results = new Map<IrValueId, SlotType>();
  const again: IrInstr[] = [];
  const used = valuesReadOutside(fn, inside);
  const open = new Set(used);
  for (const instr of [...instrs].reverse()) {
    if (instr.result === null || !open.delete(instr.result)) continue;
    const type = types.get(instr.result)!;
    if (type.kind === "val") results.set(instr.result, type);
    else if (touchesNothing(effectsOf(instr)) && nestedBuffers(instr).length === 0) {
      again.unshift(instr);
      for (const use of directUses(instr)) open.add(use);
    } else return undefined;
  }
  return used.some((value) => open.has(value)) ? undefined : { results, again };
}

/**
 * `run` from its first test to the last instruction that a test or a store says something about, and what only that needs in
 * front of it: most of it is for a rare arm alone. `inside` has the nested instructions too.
 */
function trimmed(fn: IrFunction, run: readonly IrInstr[], behindTests: ReadonlySet<IrInstr>) {
  let end = run.length;
  while (!hasRareArm(run[end - 1]!) && !behindTests.has(run[end - 1]!)) end--;
  let first = run.findIndex(hasRareArm);
  const inside = new Set<IrInstr>();
  for (const instr of run.slice(first, end)) forEachInstrDeep(instr, (part) => inside.add(part));
  const isRead = readsOutside(fn, inside);
  for (; first > 0; first--) {
    const instr = run[first - 1]!;
    if (instr.result === null || isRead(instr.result)) break;
    forEachInstrDeep(instr, (part) => inside.add(part));
  }
  return { instrs: run.slice(first, end), inside };
}
