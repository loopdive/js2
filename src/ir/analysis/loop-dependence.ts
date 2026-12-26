// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8394) Whether consecutive iterations of an outer loop may run side by side, in one pass of the inner loop. They may
 * when no iteration sees what another one stores: neither in a slot, nor in an element of an array.
 */
import {
  collectUses,
  forEachInstrDeep,
  forEachNestedBuffer,
  type IrInstr,
  type IrInstrForLoop,
  type IrValueId,
} from "../core/nodes.js";
import { addScaled, type SlotFacts } from "./affine-index.js";
import {
  COUNTING,
  type CountedLoop,
  countedLoopOf,
  hasFullGroup,
  onlyCounts,
  slotsWrittenIn,
  usesTest,
} from "./counted-loop.js";
import { accessesOf, elementsAreApart, type LoopScope, partsOf, type VecAccess } from "./element-dependence.js";
import type { SlotDef } from "./slot-ssa.js";

export interface JammableNest {
  readonly counter: CountedLoop;
  readonly inner: IrInstrForLoop;
  /** The slots every iteration needs its own copy of. Any other slot holds the same in each of them. */
  readonly ownSlots: ReadonlySet<number>;
  /** The instruction does something else in each iteration. */
  readonly varies: (instr: IrInstr) => boolean;
}

/**
 * What a nest may consist of. A list of what is allowed: a new instruction kind stays out until somebody has looked at
 * it. Nothing here calls, grows an array or leaves the loop.
 */
const JAMMABLE: ReadonlySet<IrInstr["kind"]> = new Set<IrInstr["kind"]>([
  "const",
  "binary",
  "unary",
  "select",
  "slot.read",
  "slot.write",
  "vec.len",
  "vec.get",
  "vec.set",
  "if",
  "if.stmt",
]);

/** The condition may read an element too: `elementsAreApart` asks about it. */
const SHARED: ReadonlySet<IrInstr["kind"]> = new Set([...COUNTING, "vec.get"]);

/** The largest nest measured has 225 instructions and gains; four copies of more are much code without evidence. */
const MAX_INSTRUCTIONS = 240;

/** Every value the inner loop carries takes a register in each copy: four of them gain nothing, five lose. */
const MAX_CARRIED = 3;

/** An outer loop around one inner loop, and what the questions below ask about the two. */
interface Nest extends LoopScope {
  readonly inner: IrInstrForLoop;
}

/** The nest `outer` is, when `copies` iterations of it may run side by side and that saves time. */
export function jammableNest(outer: IrInstrForLoop, copies: number, facts: SlotFacts): JammableNest | undefined {
  const inner = outer.body.find((instr) => instr.kind === "for.loop");
  const counter = inner && countedLoopOf(outer, facts);
  if (!counter || !hasFullGroup(counter, copies)) return undefined;
  const innerCounter = countedLoopOf(inner, facts);
  const nest: Nest = { outer, inner, counter, innerCounter, written: slotsWrittenIn(outer), facts };
  if (!consistsOfJammable(nest) || !slotsStartAfresh(nest)) return undefined;
  const variance = varianceOf(nest);
  if (!runsAlike(inner, variance.varies) || usesTest(outer, variance.varies)) return undefined;
  if (!lastCopyDecides(variance.ownSlots, nest)) return undefined;
  const accesses = accessesOf(nest);
  const jammable = elementsAreApart(accesses, copies, nest) && isWorthwhile(accesses, variance.ownSlots, nest);
  return jammable ? { counter, inner, ...variance } : undefined;
}

/** Known instructions only, and not too many of them. */
function consistsOfJammable({ outer, inner, counter }: Nest): boolean {
  let size = 0;
  let known = true;
  forEachInstrDeep(outer, (instr) => {
    size++;
    known &&= instr === outer || instr === inner || JAMMABLE.has(instr.kind);
  });
  return known && onlyCounts(outer, counter, SHARED) && size <= MAX_INSTRUCTIONS;
}

/**
 * The inner loop runs equally often in every iteration of the outer one. A condition computed in front of it
 * (`for (; go; )`) stays outside: such a loop never runs or never ends.
 */
function runsAlike({ cond, condValue }: IrInstrForLoop, varies: (instr: IrInstr) => boolean): boolean {
  return cond.some((instr) => instr.result === condValue) && !cond.some(varies);
}

/** Every slot the nest writes is written before it is read, in each iteration of the outer loop. */
function slotsStartAfresh({ outer, counter, written, facts }: Nest): boolean {
  let fresh = true;
  forEachInstrDeep(outer, (instr) => {
    if (instr.kind === "slot.read" && instr.slotIndex !== counter.slot && written.has(instr.slotIndex))
      fresh &&= isFresh(facts.ssa.reaching.get(instr.result!)!, outer);
  });
  return fresh;
}

/** Every way to `def` writes the slot in the same iteration of `outer`. */
function isFresh(def: SlotDef, outer: IrInstrForLoop, seen = new Set<SlotDef>()): boolean {
  if (def.kind !== "merge") return def.kind === "write";
  if (seen.has(def)) return true;
  seen.add(def);
  return def.loop !== outer && def.inputs.every((input) => isFresh(input, outer, seen));
}

/**
 * What is read after the nest is what the last iteration left: only the last copy writes the old slots. The value of
 * `if (a[j] > 0) found = j;` may come from an iteration before it. The inner loop runs in all copies or in none.
 */
function lastCopyDecides(ownSlots: ReadonlySet<number>, { outer, inner, facts }: Nest): boolean {
  const isDecided = (def: SlotDef): boolean =>
    isFresh(def, outer) ||
    (def.kind === "merge" && (def.loop === outer || (def.loop === inner && def.inputs.every(isDecided))));
  // From what the reads see back to the nest. The set grows while it is walked, because a function may be long.
  const seen = new Set<SlotDef>();
  for (const [value, def] of facts.ssa.reaching) {
    const read = facts.defs.get(value);
    if (read?.kind === "slot.read" && ownSlots.has(read.slotIndex)) seen.add(def);
  }
  for (const def of seen) {
    if (def.kind === "unknown") return false;
    if (def.kind !== "merge") continue;
    // The inputs of a loop are what comes from in front of it and what its own iteration leaves.
    if (def.loop !== outer) for (const input of def.inputs) seen.add(input);
    else if (!def.inputs.slice(1).every(isDecided)) return false;
  }
  return true;
}

/**
 * What differs between the iterations of the outer loop: it depends on the counter, through an operand or a slot, or it
 * stores an element. `if (flag) c[3] += 1;` names no counter, but adds to what the iteration before left in the array.
 */
function varianceOf({ outer, inner, counter }: Nest): Pick<JammableNest, "ownSlots" | "varies"> {
  const values = new Set<IrValueId>();
  const ownSlots = new Set<number>();
  const varies = (instr: IrInstr): boolean => {
    if (instr.kind === "vec.set") return true;
    if (instr.kind === "slot.read" && instr.slotIndex === counter.slot) return true;
    if ((instr.kind === "slot.read" || instr.kind === "slot.write") && ownSlots.has(instr.slotIndex)) return true;
    let nested = false;
    forEachNestedBuffer(instr, (buffer) => {
      nested ||= buffer.some(varies);
    });
    return nested || collectUses(instr).some((value) => values.has(value));
  };
  const parts = [...outer.cond, ...outer.body.flatMap((instr) => (instr === inner ? partsOf(inner) : [instr]))];
  let known: number;
  do {
    known = values.size + ownSlots.size;
    for (const part of parts.filter(varies)) {
      // Each iteration gets its own copy of the part, with everything in it.
      forEachInstrDeep(part, (instr) => {
        if (instr.result !== null) values.add(instr.result);
        if (instr.kind === "slot.write") ownSlots.add(instr.slotIndex);
      });
    }
  } while (values.size + ownSlots.size > known);
  return { ownSlots, varies };
}

/**
 * Each step of the inner loop waits for what the step before it computed, in a slot or in one element of an array. The
 * processor runs steps that do not wait side by side as it is.
 */
function isWorthwhile(
  accesses: readonly VecAccess[],
  ownSlots: ReadonlySet<number>,
  { inner, innerCounter, facts }: Nest,
): boolean {
  const carried = new Set<number>();
  for (const part of inner.body) {
    forEachInstrDeep(part, (instr) => {
      if (instr.kind !== "slot.read" || !ownSlots.has(instr.slotIndex)) return;
      const seen = facts.ssa.reaching.get(instr.result!);
      if (seen?.kind === "merge" && seen.loop === inner) carried.add(instr.slotIndex);
    });
  }
  if (carried.size > 0) return carried.size <= MAX_CARRIED;
  const isUpdated = ({ index, array }: VecAccess): boolean =>
    index !== undefined &&
    !(innerCounter && index.terms.has(innerCounter.header)) &&
    accesses.some(({ instr, inInner, array: loaded, index: from }) => {
      const distance = instr.kind === "vec.get" && inInner && loaded === array && from && addScaled(index, from, -1);
      return distance && distance.constant === 0 && distance.terms.size === 0;
    });
  return accesses.some((store) => store.instr.kind === "vec.set" && store.inInner && isUpdated(store));
}
