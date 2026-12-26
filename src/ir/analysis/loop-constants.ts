// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9566) What is the same in all passes of a loop that calls nothing and writes no global. */
import { collectUses, forEachInstrDeep, type IrInstr, type IrType, type IrValueId } from "../core/nodes.js";
import type { SlotFacts } from "./affine-index.js";
import { REPEATABLE } from "./loop-range.js";
import { slotsWrittenIn } from "./loop-slots.js";
import { type IrLoop, unguarded } from "./slot-ssa.js";
import { neverFails } from "./speculation.js";

/**
 * What stays the same as long as the loop runs: what a slot holds in front of it, or a value. One that is computed in the
 * loop is computed from such values alone, by instructions that may as well run in front of it, also where the loop does
 * not get to them: `if (size > 0) n = (w / size) | 0` divides by zero there.
 */
export type LoopConstant = { readonly type: IrType } & (
  | { readonly value: IrValueId; readonly slot?: never }
  | { readonly value?: never; readonly slot: number }
);

export const keyOf = ({ value, slot }: LoopConstant): string =>
  value === undefined ? `slot ${slot}` : `value ${value}`;

export function instructionsOf(loop: IrLoop): ReadonlySet<IrInstr> {
  const inside = new Set<IrInstr>();
  forEachInstrDeep(loop, (instr) => void inside.add(instr));
  return inside;
}

export class LoopConstants {
  /** The loop's own instructions, and the slots that they write. */
  readonly inside: ReadonlySet<IrInstr>;
  readonly written: ReadonlySet<number>;
  readonly #facts: SlotFacts;
  readonly #types: ReadonlyMap<IrValueId, IrType>;
  readonly #stays = new Map<IrValueId, boolean>();
  readonly #reads = new Map<string, LoopConstant>();

  constructor(loop: IrLoop, facts: SlotFacts, types: ReadonlyMap<IrValueId, IrType>) {
    this.inside = instructionsOf(loop);
    this.written = slotsWrittenIn(loop);
    this.#facts = facts;
    this.#types = types;
  }

  /** What `value` is in all passes, if it is the same in them. */
  of(value: IrValueId): LoopConstant | undefined {
    const def = this.#facts.defs.get(value);
    const type = this.#types.get(value)!;
    if (def?.kind !== "slot.read" || !this.inside.has(def))
      return this.#staysTheSame(value) ? this.#firstLike({ value, type }, def) : undefined;
    if (!this.written.has(def.slotIndex)) return { slot: def.slotIndex, type };
    const seen = unguarded(this.#facts.ssa.reaching.get(value)!);
    return seen.kind === "write" ? this.of(seen.write.value) : undefined;
  }

  /** What `constant` is in all passes was read before, if it is a global or the length of an array. */
  #firstLike(constant: LoopConstant, def: IrInstr | undefined): LoopConstant {
    let read: string | undefined;
    if (def?.kind === "global.get") read = def.target.binding.bindingId;
    if (def?.kind === "vec.len") read = `length of ${keyOf(this.of(def.vec)!)}`;
    if (read === undefined || !this.inside.has(def!)) return constant;
    const first = this.#reads.get(read) ?? constant;
    this.#reads.set(read, first);
    return first;
  }

  #staysTheSame(value: IrValueId): boolean {
    const def = this.#facts.defs.get(value);
    if (!def || !this.inside.has(def)) return true;
    let stays = this.#stays.get(value);
    if (stays === undefined) {
      stays =
        def.kind === "slot.read"
          ? !this.written.has(def.slotIndex)
          : this.#mayRunEarly(def) && collectUses(def).every((operand) => this.#staysTheSame(operand));
      this.#stays.set(value, stays);
    }
    return stays;
  }

  /** On linear memory, where the threads are, an array that is null has some length too. Nobody but the passes uses it. */
  #mayRunEarly(instr: IrInstr): boolean {
    return REPEATABLE.has(instr.kind) && (instr.kind === "vec.len" || neverFails(instr, this.#facts.defs));
  }
}
