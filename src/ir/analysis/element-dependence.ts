// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8394, #8495) Whether neighbouring iterations of a counted loop touch different elements of arrays. How many of them
 * are asked about is the caller's choice: as many as one pass of an unrolled loop runs, or as many as a vector holds.
 */
import {
  forEachInstrDeep,
  type IrInstr,
  type IrInstrForLoop,
  type IrInstrVecGet,
  type IrInstrVecSet,
  type IrValueId,
} from "../core/nodes.js";
import { calledIntrinsic } from "../core/node-questions.js";
import { IR_TYPED_ARRAY_NEW_PREFIX } from "../core/vector-runtime.js";
import { addScaled, type Affine, affineForms, type AffineTerm, type SlotFacts } from "./affine-index.js";
import type { CountedLoop } from "./counted-loop.js";
import { instructionsOf } from "./loop-constants.js";

/** A loop whose iterations are compared, with the one loop it may have inside. */
export interface LoopScope {
  readonly outer: IrInstrForLoop;
  readonly inner?: IrInstrForLoop;
  readonly counter: CountedLoop;
  readonly innerCounter?: CountedLoop;
  /** The slots the loop writes. */
  readonly written: ReadonlySet<number>;
  readonly facts: SlotFacts;
}

export function partsOf(loop: IrInstrForLoop): readonly IrInstr[] {
  return [...loop.cond, ...loop.body, ...loop.update];
}

export interface VecAccess {
  readonly instr: IrInstrVecGet | IrInstrVecSet;
  /** The instruction of the outer body, or of the inner loop, that is or contains the access. */
  readonly part: IrInstr;
  readonly inInner: boolean;
  /** What allocates the array, or is known to be an array of its own; `undefined` when it may be any array. */
  readonly array: IrValueId | undefined;
  /** Its terms are the two counters and what stays the same as long as the outer loop runs. */
  readonly index: Affine | undefined;
}

export function accessesOf({ outer, inner, counter, innerCounter, written, facts }: LoopScope): readonly VecAccess[] {
  const { defs, ssa } = facts;
  const inside = instructionsOf(outer);
  const termOf = (value: IrValueId): AffineTerm | undefined => {
    const read = defs.get(value);
    if (!read || !inside.has(read)) return value;
    const seen = ssa.reaching.get(value);
    if (read.kind !== "slot.read" || seen?.kind !== "merge") return undefined;
    const known = seen === counter.header || seen === innerCounter?.header || !written.has(read.slotIndex);
    return known ? seen : undefined;
  };
  const allocationOf = (vec: IrValueId): IrValueId | undefined => {
    const def = defs.get(vec);
    if ((def && allocatesArray(def)) || facts.passes?.arrays.has(vec)) return vec;
    if (outer.isChecked && !(def && inside.has(def))) return vec;
    const seen = ssa.reaching.get(vec);
    return seen?.kind === "write" ? allocationOf(seen.write.value) : undefined;
  };
  const isSteady = (term: AffineTerm): boolean => term !== counter.header && term !== innerCounter?.header;
  const formOf = affineForms(facts, termOf, isSteady);
  const accesses: VecAccess[] = [];
  for (const instr of [...outer.cond, ...outer.body]) {
    const inInner = instr === inner;
    for (const part of instr === inner ? partsOf(inner) : [instr]) {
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

export const allocatesArray = (instr: IrInstr): boolean =>
  instr.kind === "vec.new_fixed" || calledIntrinsic(instr)?.startsWith(IR_TYPED_ARRAY_NEW_PREFIX) === true;

/** No iteration of a group reads or stores an element another one stores, unless the copies keep the old order. */
export function elementsAreApart(
  accesses: readonly VecAccess[],
  copies: number,
  { counter, innerCounter }: LoopScope,
): boolean {
  if (counter.isDivided) return true;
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
