// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { isFullDataWord, isView, literalStringText } from "../core/node-questions.js";
import type { IrFunction } from "../core/nodes.js";
import type { IrUnitId } from "../identity.js";
import { Kind } from "../packed/codes.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { placesOf, type Places } from "../packed/places.js";

export type Queries = ReadonlyMap<IrUnitId, NonNullable<IrFunction["literalFieldQuery"]>>;

/** Where values come from and go to, for one round. The columns by value or by row stay as the function was then. */
export class RecordFacts {
  /** By value: the instruction that answers it. */
  readonly #definition: Int32Array;
  /** By value: the place of its first use in `operands`; by place: that of the next use of the same value. */
  readonly #firstUse: Int32Array;
  readonly #nextUse: Int32Array;
  /** By place in `operands`: whose operand it is. */
  readonly #user: Int32Array;
  /** By value: whether a terminator uses it. */
  readonly #leaves: Uint8Array;
  readonly places: Places;

  constructor(
    readonly packed: PackedFunction,
    readonly queries?: Queries,
  ) {
    const { operands, result, uses, useCount } = packed;
    this.#definition = new Int32Array(packed.valueRange).fill(NONE);
    this.#firstUse = new Int32Array(packed.valueRange).fill(NONE);
    this.#nextUse = new Int32Array(packed.operandCount);
    this.#user = new Int32Array(packed.operandCount);
    this.#leaves = new Uint8Array(packed.valueRange);
    this.places = placesOf(packed);
    const { rows } = this.places;
    // Backwards, so that the first use comes first in the list of its value.
    for (let at = rows.length - 1; at >= 0; at--) {
      const instr = rows[at]!;
      if (result[instr] !== NONE) this.#definition[result[instr]!] = instr;
      for (let use = uses[instr]! + useCount[instr]! - 1; use >= uses[instr]!; use--) {
        const value = operands[use]!;
        this.#user[use] = instr;
        this.#nextUse[use] = this.#firstUse[value]!;
        this.#firstUse[value] = use;
      }
    }
    packed.forEachTerminatorUse((value) => (this.#leaves[value] = 1));
  }

  /** The instructions that use `value`, in program order. */
  usersOf(value: number): readonly number[] {
    const users: number[] = [];
    for (let use = this.#firstUse[value]!; use !== NONE; use = this.#nextUse[use]!)
      if (users.at(-1) !== this.#user[use]) users.push(this.#user[use]!);
    return users;
  }

  leaves(holders: ReadonlyMap<number, number>): boolean {
    for (const value of holders.keys()) if (this.#leaves[value]) return true;
    return false;
  }

  definition(value: number): number {
    return this.#definition[value]!;
  }

  /** The row behind any carrier coercions, or NONE for a parameter. */
  unboxed(value: number): number {
    let definition = this.definition(value);
    while (definition !== NONE && this.packed.operationOf(definition) === Kind["coerce.to_externref"])
      definition = this.#definition[this.packed.operandOf(definition, 0)]!;
    return definition;
  }

  stringOf(value: number): string | undefined {
    return literalStringText(this.packed.sources[this.unboxed(value)]);
  }

  isFullDataWord(value: number): boolean {
    const source = this.packed.sources[this.#definition[value]!];
    return isFullDataWord(source);
  }
}

export function literalUses(creation: number, facts: RecordFacts, vector = false) {
  const { packed } = facts;
  const holders = new Map([[packed.result[creation]!, creation]]);
  const uses: number[] = [];
  // The map grows while it is walked: a copy is a holder, too.
  for (const holder of holders.keys())
    for (const user of facts.usersOf(holder)) {
      const copy = vector ? isView(packed.sources[user]) : packed.operationOf(user) === Kind["coerce.to_externref"];
      const result = packed.result[user]!;
      if (copy && result !== NONE) holders.set(result, user);
      else uses.push(user);
    }
  return { holders, uses };
}
