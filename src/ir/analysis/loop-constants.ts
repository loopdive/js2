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
import type { IrClassShape } from "../core/types.js";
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

/** (#10010) What reads objects. It only fails for one of another class than expected, see `loop-reads.ts`. */
export const READS_OBJECTS: ReadonlySet<IrInstr["kind"]> = new Set<IrInstr["kind"]>([
  "class.get",
  "class.instanceof",
  "coerce.from_externref",
  "coerce.to_externref",
]);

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
  #classes: ReadonlyMap<string, IrClassShape> | undefined;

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
    if (def?.kind !== "slot.read" || !this.inside.has(def)) {
      if (!this.staysTheSame(value)) return undefined;
      const isGuard = def?.kind === "if" && this.inside.has(def) && this.isGuard(def);
      return isGuard ? this.of(def.thenValue) : this.#firstLike({ value, type }, def);
    }
    if (!this.written.has(def.slotIndex)) return { slot: def.slotIndex, type };
    const seen = unguarded(this.#facts.ssa.reaching.get(value)!);
    return seen.kind === "write" ? this.of(seen.write.value) : undefined;
  }

  /** What `constant` is in all passes was read before, if it is a global, a field or the length of an array. */
  #firstLike(constant: LoopConstant, def: IrInstr | undefined): LoopConstant {
    let read: string | undefined;
    if (def?.kind === "global.get") read = def.target.binding.bindingId;
    if (def?.kind === "vec.len") read = `length of ${keyOf(this.of(def.vec)!)}`;
    if (def?.kind === "class.get")
      read = `${def.fieldName} of ${keyOf(this.objectBehind(def.value))} as ${this.classOf(this.#types.get(def.value)!)?.classId}`;
    if (read === undefined || !this.inside.has(def!)) return constant;
    const first = this.#reads.get(read) ?? constant;
    this.#reads.set(read, first);
    return first;
  }

  /** What `value`, which stays the same, refers to, without the types that it is seen as on the way. */
  objectBehind(value: IrValueId): LoopConstant {
    const constant = this.of(value)!;
    const def = constant.value === undefined ? undefined : this.#facts.defs.get(constant.value);
    const isView = def?.kind === "coerce.from_externref" || def?.kind === "coerce.to_externref";
    return isView ? this.objectBehind(def.value) : constant;
  }

  staysTheSame(value: IrValueId): boolean {
    const def = this.#facts.defs.get(value);
    if (!def || !this.inside.has(def)) return true;
    let stays = this.#stays.get(value);
    if (stays === undefined) {
      if (def.kind === "slot.read") stays = !this.written.has(def.slotIndex);
      else if (def.kind === "if")
        stays = this.staysTheSame(def.cond) && this.#armStays(def.then) && this.#choiceStays(def);
      else stays = this.#mayRunEarly(def) && collectUses(def).every((operand) => this.staysTheSame(operand));
      this.#stays.set(value, stays);
    }
    return stays;
  }

  #choiceStays(choice: IrInstrIf): boolean {
    return this.staysTheSame(choice.thenValue) && (this.isGuard(choice) || this.staysTheSame(choice.elseValue));
  }

  readonly #armStays = (arm: readonly IrInstr[]): boolean =>
    arm.every(({ result }) => result !== null && this.staysTheSame(result));

  /** (#10010) `object instanceof Class ? read : …`, where the latter is nothing that may run in front of the loop. */
  isGuard({ cond, else: otherwise }: IrInstrIf): boolean {
    return this.#facts.defs.get(cond)?.kind === "class.instanceof" && !this.#armStays(otherwise);
  }

  /** On linear memory, where the threads are, an array that is null has some length too. Nobody but the passes uses it. */
  #mayRunEarly(instr: IrInstr): boolean {
    if (instr.kind === "coerce.from_externref") return this.classOf(instr.resultType!) !== undefined;
    if (READS_OBJECTS.has(instr.kind)) return true;
    return REPEATABLE.has(instr.kind) && (instr.kind === "vec.len" || neverFails(instr, this.#facts.defs));
  }

  /** The class whose instances a value of `type` refers to. */
  classOf(type: IrType): IrClassShape | undefined {
    if (type.kind === "class") return type.shape;
    if (type.kind !== "val" || type.typeRef?.binding.kind !== "class") return undefined;
    this.#classes ??= new Map(
      [...this.#types.values()].flatMap((known) =>
        known.kind === "class" ? [[known.shape.classId, known.shape]] : [],
      ),
    );
    return this.#classes.get(type.typeRef.binding.classId);
  }
}
