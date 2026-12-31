// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9566) What is the same in all passes of a loop that writes nothing but variables and elements of arrays. */
import {
  collectUses,
  forEachInstrDeep,
  type IrInstr,
  type IrInstrIf,
  type IrType,
  type IrValueId,
} from "../core/nodes.js";
import { isInstanceViewed } from "../core/frame-forms.js";
import { isView } from "../core/node-questions.js";
import type { SlotFacts } from "./affine-index.js";
import { REPEATABLE } from "./loop-range.js";
import { slotsWrittenIn } from "./loop-slots.js";
import { mayBeInPass, type NumberFunctions } from "./number-functions.js";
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

/**
 * (#10010) What reads objects. A cast fails for an object of another class, and a field is read behind one: `loop-reads.ts`
 * has the program ask for the class before either runs in front of the loop.
 */
export const READS_OBJECTS: ReadonlySet<IrInstr["kind"]> = new Set<IrInstr["kind"]>([
  "class.get",
  "class.instanceof",
  "coerce.from_externref",
  "coerce.to_externref",
]);

/** `root` and all in it, from the outside in. */
export function instructionsOf(root: IrInstr): ReadonlySet<IrInstr> {
  const inside = new Set<IrInstr>();
  forEachInstrDeep(root, (instr) => void inside.add(instr));
  return inside;
}

export class LoopConstants {
  /** The loop's own instructions, and the slots that they write. */
  readonly inside: ReadonlySet<IrInstr>;
  readonly written: ReadonlySet<number>;
  readonly #facts: SlotFacts;
  readonly #types: ReadonlyMap<IrValueId, IrType>;
  readonly #costOfCall: NumberFunctions;
  readonly #stays = new Map<IrValueId, boolean>();
  readonly #reads = new Map<string, LoopConstant>();

  constructor(loop: IrLoop, facts: SlotFacts, types: ReadonlyMap<IrValueId, IrType>, costOfCall: NumberFunctions) {
    this.inside = instructionsOf(loop);
    this.written = slotsWrittenIn(loop);
    this.#facts = facts;
    this.#types = types;
    this.#costOfCall = costOfCall;
  }

  /** What `value` is in all passes, if it is the same in them. */
  of(value: IrValueId): LoopConstant | undefined {
    if (!this.staysTheSame(value)) return undefined;
    const source = this.sourceOf(value);
    const def = this.#facts.defs.get(source);
    const type = this.#types.get(source)!;
    if (def?.kind === "slot.read" && this.inside.has(def)) return { slot: def.slotIndex, type };
    return this.#firstLike({ value: source, type }, def);
  }

  /** Where the loop has `value`, which stays the same, from: what a slot got before, or what a guard reads. */
  sourceOf(value: IrValueId): IrValueId {
    const def = this.#facts.defs.get(value);
    if (!def || !this.inside.has(def)) return value;
    if (def.kind === "if" && this.isGuard(def)) return this.sourceOf(def.thenValue);
    if (def.kind === "slot.read" && this.written.has(def.slotIndex)) return this.sourceOf(this.#storedBefore(value)!);
    return value;
  }

  /** What the slot that `read` reads always got before, in the same pass. */
  #storedBefore(read: IrValueId): IrValueId | undefined {
    const seen = unguarded(this.#facts.ssa.reaching.get(read)!);
    return seen.kind === "write" ? seen.write.value : undefined;
  }

  /** What `constant` is in all passes was read before, if it is a global, a field or the length of an array. */
  #firstLike(constant: LoopConstant, def: IrInstr | undefined): LoopConstant {
    const read = def && this.inside.has(def) ? this.#nameOfRead(def) : undefined;
    if (read === undefined) return constant;
    const first = this.#reads.get(read) ?? constant;
    this.#reads.set(read, first);
    return first;
  }

  /** Two reads with one name read the same. */
  #nameOfRead(instr: IrInstr): string | undefined {
    if (instr.kind === "global.get") return instr.target.binding.bindingId;
    if (instr.kind === "vec.len") return `length of ${keyOf(this.of(instr.vec)!)}`;
    if (instr.kind !== "class.get") return undefined;
    // A subclass can have the field elsewhere, and only its own cast lets one read it there.
    const type = this.#types.get(instr.value)!;
    const seenAs = type.kind === "class" ? type.shape.classId : "";
    return `${instr.fieldName} of ${keyOf(this.objectBehind(instr.value))} as ${seenAs}`;
  }

  /** What `value`, which stays the same, refers to, without the types that it is seen as on the way. */
  objectBehind(value: IrValueId): LoopConstant {
    const constant = this.of(value)!;
    const def = constant.value === undefined ? undefined : this.#facts.defs.get(constant.value);
    return isView(def) ? this.objectBehind(def.value) : constant;
  }

  staysTheSame(value: IrValueId): boolean {
    const def = this.#facts.defs.get(value);
    if (!def || !this.inside.has(def)) return true;
    let stays = this.#stays.get(value);
    if (stays === undefined) {
      stays = this.#repeats(value, def);
      this.#stays.set(value, stays);
    }
    return stays;
  }

  /**
   * The loop's instructions that compute `values`, in their order, if running them once more behind the loop answers what
   * the loop computed last. Not through a choice: that may stand for the read of an object that was another one.
   */
  computationsOf(values: readonly IrValueId[]): readonly IrInstr[] | undefined {
    const found = new Set<IrInstr>();
    const add = (value: IrValueId): boolean => {
      const def = this.#facts.defs.get(value);
      if (!def || !this.inside.has(def) || found.has(def)) return true;
      const isRepeatable = def.kind !== "if" && !(def.kind === "slot.read" && this.written.has(def.slotIndex));
      if (!isRepeatable || !this.staysTheSame(value) || !collectUses(def).every(add)) return false;
      found.add(def);
      return true;
    };
    return values.every(add) ? [...found] : undefined;
  }

  #repeats(value: IrValueId, def: IrInstr): boolean {
    if (def.kind === "if") return this.#choiceStays(def);
    if (def.kind !== "slot.read") return this.#mayRunEarly(def) && collectUses(def).every(this.staysTheSame, this);
    if (!this.written.has(def.slotIndex)) return true;
    const stored = this.#storedBefore(value);
    return stored !== undefined && this.staysTheSame(stored);
  }

  #choiceStays(choice: IrInstrIf): boolean {
    const { cond, then, thenValue, else: otherwise, elseValue } = choice;
    if (!this.staysTheSame(cond) || !this.#armStays(then, thenValue)) return false;
    return this.isGuard(choice) || this.#armStays(otherwise, elseValue);
  }

  #armStays(arm: readonly IrInstr[], value: IrValueId): boolean {
    return this.staysTheSame(value) && arm.every(({ result }) => result !== null && this.staysTheSame(result));
  }

  /**
   * (#10010) `object instanceof Class ? read : …`, where the latter is nothing that a pass may do. It counts as the read:
   * either the program asks for the class in front of the loop, or this stays in the loop, which is not divided then.
   */
  isGuard({ cond, else: otherwise }: IrInstrIf): boolean {
    if (this.#facts.defs.get(cond)?.kind !== "class.instanceof") return false;
    let isImpossible = false;
    for (const instr of otherwise)
      forEachInstrDeep(instr, (nested) => {
        const stays = nested.result !== null && this.staysTheSame(nested.result);
        isImpossible ||= !stays && !mayBeInPass(nested, this.#costOfCall);
      });
    return isImpossible;
  }

  /** On linear memory, where the threads are, an array that is null has some length too. Nobody but the passes uses it. */
  #mayRunEarly(instr: IrInstr): boolean {
    if (instr.kind === "coerce.from_externref") return isInstanceViewed(instr.resultType!);
    if (READS_OBJECTS.has(instr.kind)) return true;
    return REPEATABLE.has(instr.kind) && (instr.kind === "vec.len" || neverFails(instr, this.#facts.defs));
  }
}
