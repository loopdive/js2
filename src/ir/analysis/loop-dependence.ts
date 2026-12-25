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
  type IrInstrVecGet,
  type IrInstrVecSet,
  type IrValueId,
} from "../core/nodes.js";
import { addScaled, type Affine, affineForms, type AffineTerm, type SlotFacts } from "./affine-index.js";
import { type CountedLoop, countedLoopOf } from "./counted-loop.js";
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

/** The largest nest measured has 225 instructions and gains; four copies of more are much code without evidence. */
const MAX_INSTRUCTIONS = 240;

/** Every value the inner loop carries takes a register in each copy: four of them gain nothing, five lose. */
const MAX_CARRIED = 3;

/** An outer loop around one inner loop, and what the questions below ask about the two. */
interface Nest {
  readonly outer: IrInstrForLoop;
  readonly inner: IrInstrForLoop;
  readonly counter: CountedLoop;
  readonly innerCounter: CountedLoop | undefined;
  /** The slots the nest writes. */
  readonly written: ReadonlySet<number>;
  readonly facts: SlotFacts;
}

/** The nest `outer` is, when `copies` iterations of it may run side by side and that saves time. */
export function jammableNest(outer: IrInstrForLoop, copies: number, facts: SlotFacts): JammableNest | undefined {
  const inner = outer.body.find((instr) => instr.kind === "for.loop");
  const counter = inner && countedLoopOf(outer, facts);
  if (!counter || !hasFullGroup(counter, copies)) return undefined;
  const written = new Set<number>();
  forEachInstrDeep(outer, (instr) => {
    if (instr.kind === "slot.write") written.add(instr.slotIndex);
  });
  const nest: Nest = { outer, inner, counter, innerCounter: countedLoopOf(inner, facts), written, facts };
  if (!consistsOfJammable(nest) || !slotsStartAfresh(nest)) return undefined;
  const variance = varianceOf(nest);
  if (!runsAlike(inner, variance.varies) || usesTest(outer, variance.varies)) return undefined;
  if (!lastCopyDecides(variance.ownSlots, nest)) return undefined;
  const accesses = accessesOf(nest);
  const jammable = elementsAreApart(accesses, copies, nest) && isWorthwhile(accesses, variance.ownSlots, nest);
  return jammable ? { counter, inner, ...variance } : undefined;
}

/** The counter reaches a full group, and counting one group past the start or the bound does not wrap. */
function hasFullGroup({ first, last, step }: CountedLoop, copies: number): boolean {
  const group = copies * step;
  // The bound is a length: an array of nearly 2^31 numbers would take 16 GB.
  if (last === undefined) return group < 2 ** 16 && first + group < 2 ** 31;
  return last + group < 2 ** 31 && first + group - step <= last;
}

/** Known instructions only, and the outer condition and update, which run once for a whole group, only count. */
function consistsOfJammable({ outer, inner, counter }: Nest): boolean {
  let size = 0;
  let known = true;
  forEachInstrDeep(outer, (instr) => {
    size++;
    known &&= instr === outer || instr === inner || JAMMABLE.has(instr.kind);
  });
  const counts = [...outer.cond, ...outer.update].every((instr) =>
    instr.kind === "slot.write" ? instr.slotIndex === counter.slot : instr.result !== null && instr.kind !== "if",
  );
  return known && counts && size <= MAX_INSTRUCTIONS;
}

/** The outer condition computes for the last iteration of a group what the others would need of their own. */
function usesTest({ cond, body }: IrInstrForLoop, varies: (instr: IrInstr) => boolean): boolean {
  const tested = new Set(cond.filter(varies).map((instr) => instr.result));
  return body.some((instr) => collectUses(instr, { deep: true }).some((value) => tested.has(value)));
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

function partsOf(loop: IrInstrForLoop): readonly IrInstr[] {
  return [...loop.cond, ...loop.body, ...loop.update];
}

interface VecAccess {
  readonly instr: IrInstrVecGet | IrInstrVecSet;
  /** The instruction of the outer body, or of the inner loop, that is or contains the access. */
  readonly part: IrInstr;
  readonly inInner: boolean;
  /** The instruction that allocates the array; `undefined` when it may be any array. */
  readonly array: IrValueId | undefined;
  /** Its terms are the two counters and what stays the same as long as the outer loop runs. */
  readonly index: Affine | undefined;
}

function accessesOf({ outer, inner, counter, innerCounter, written, facts }: Nest): readonly VecAccess[] {
  const { defs, ssa } = facts;
  const inside = new Set<IrValueId>();
  forEachInstrDeep(outer, (instr) => {
    if (instr.result !== null) inside.add(instr.result);
  });
  const termOf = (value: IrValueId): AffineTerm | undefined => {
    if (!inside.has(value)) return value;
    const read = defs.get(value);
    const seen = ssa.reaching.get(value);
    if (read?.kind !== "slot.read" || seen?.kind !== "merge") return undefined;
    const known = seen === counter.header || seen === innerCounter?.header || !written.has(read.slotIndex);
    return known ? seen : undefined;
  };
  const allocationOf = (vec: IrValueId): IrValueId | undefined => {
    if (defs.get(vec)?.kind === "vec.new_fixed") return vec;
    const seen = ssa.reaching.get(vec);
    return seen?.kind === "write" ? allocationOf(seen.write.value) : undefined;
  };
  const formOf = affineForms(facts, termOf);
  const accesses: VecAccess[] = [];
  for (const instr of [...outer.cond, ...outer.body]) {
    const inInner = instr === inner;
    for (const part of inInner ? partsOf(inner) : [instr]) {
      forEachInstrDeep(part, (access) => {
        if (access.kind !== "vec.get" && access.kind !== "vec.set") return;
        accesses.push({
          instr: access,
          part,
          inInner,
          array: allocationOf(access.vec),
          index: formOf(access.index),
        });
      });
    }
  }
  return accesses;
}

/** No iteration of a group reads or stores an element another one stores, unless the copies keep the old order. */
function elementsAreApart(accesses: readonly VecAccess[], copies: number, { counter, innerCounter }: Nest): boolean {
  const mayMeet = (store: VecAccess, other: VecAccess): boolean => {
    if (store.array !== undefined && other.array !== undefined && store.array !== other.array) return false;
    // The copies of one part outside of the inner loop run one after the other.
    if (store.part === other.part && !store.inInner) return false;
    const distance = store.index && other.index && addScaled(store.index, other.index, -1);
    if (!distance || distance.terms.size > 0) return true;
    const perIteration = Math.imul(store.index.terms.get(counter.header) ?? 0, counter.step);
    const perInner = innerCounter ? Math.abs(store.index.terms.get(innerCounter.header) ?? 0) : 0;
    for (let apart = 1 - copies; apart < copies; apart++) {
      const gap = Math.abs((Math.imul(perIteration, apart) + distance.constant) | 0);
      if (apart !== 0 && innerCounterCloses(gap, perInner, innerCounter)) return true;
    }
    return false;
  };
  return accesses.every((store) => store.instr.kind !== "vec.set" || !accesses.some((other) => mayMeet(store, other)));
}

/** Two values of the inner counter, whose steps of one move an index by `perInner`, make up for `gap`. */
function innerCounterCloses(gap: number, perInner: number, counter: CountedLoop | undefined): boolean {
  if (gap === 0 || perInner === 0) return gap === 0;
  if (counter?.last === undefined) return true;
  // After the loop the counter is at most one step past the last value.
  const range = counter.last + counter.step - counter.first;
  return gap + perInner * range >= 2 ** 32 || (gap % perInner === 0 && gap / perInner <= range);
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
