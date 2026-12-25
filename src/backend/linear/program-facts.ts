// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9617) What holds for every reference that a place of the program ever holds: that it is not null, and its type. A
// function relies on that where it reads the place, and needs no test of its own.
//
// The analysis claims at first that no place holds anything. It follows the program from where the host enters it, and
// each reference that arrives at a place weakens the claim about it. The functions that relied on the claim are looked
// at again, until nothing changes any more. So two functions that only pass a value back and forth prove it together.

import type { ValType } from "../../wasm/model/instructions.js";
import type { FuncTypeDef } from "../../wasm/model/module-records.js";
import { isScalar } from "../../wasm/physical/numeric-signatures.js";
import type { DeclaredTypes } from "./declared-types.js";
import { joinKnown, type Known, NOTHING_YET } from "./known.js";
import type { Place, Places } from "./places.js";

/** What the lowering of a function asks and tells about the places it names. */
export interface PlaceFacts {
  /** What is known of the value of `type` that the place holds: nothing of a number. */
  read(place: Place, type: ValType): Known;
  /** The place may hold a value of which `known` holds. */
  write(place: Place, type: ValType, known: Known): void;
  /** The function may run. */
  reach(fn: number): void;
}

/** Code that is not looked at may call `fn`, with anything. */
export function expose(
  { facts, places }: { readonly facts: PlaceFacts; readonly places: Places },
  fn: number,
  { params }: FuncTypeDef,
): void {
  facts.reach(fn);
  params.forEach((type, index) => facts.write(places.parameter(fn, index), type, {}));
}

/** Relies on the declared types alone. */
export const DECLARED_ONLY: PlaceFacts = { read: () => ({}), write() {}, reach() {} };

export class ProgramFacts implements PlaceFacts {
  readonly #types: DeclaredTypes;
  readonly #known = new Map<Place, Known>();
  /** The functions that relied on what was known of the place. */
  readonly #readers = new Map<Place, Set<number>>();
  readonly #reached = new Set<number>();
  readonly #pending = new Set<number>();
  #reader: number | undefined;

  constructor(types: DeclaredTypes) {
    this.#types = types;
  }

  read(place: Place, type: ValType): Known {
    if (isScalar(type)) return {};
    if (this.#reader !== undefined) {
      const readers = this.#readers.get(place);
      if (readers) readers.add(this.#reader);
      else this.#readers.set(place, new Set([this.#reader]));
    }
    return this.#known.get(place) ?? NOTHING_YET;
  }
  write(place: Place, type: ValType, known: Known): void {
    if (isScalar(type)) return;
    const before = this.#known.get(place) ?? NOTHING_YET;
    const after = joinKnown(this.#types, before, known);
    if (after.nonNull === before.nonNull && after.type === before.type) return;
    this.#known.set(place, after);
    for (const reader of this.#readers.get(place) ?? []) this.#pending.add(reader);
  }
  reach(fn: number): void {
    if (this.#reached.has(fn)) return;
    this.#reached.add(fn);
    this.#pending.add(fn);
  }

  /**
   * Has `look` go through every function that may run, until all claims hold. What it made of a function when it looked
   * last relies on nothing else, so that is the answer for it; a function that never runs has none.
   */
  solve<T>(look: (fn: number) => T): ReadonlyMap<number, T> {
    const answers = new Map<number, T>();
    for (const fn of this.#pending) {
      this.#pending.delete(fn);
      this.#reader = fn;
      answers.set(fn, look(fn));
    }
    this.#reader = undefined;
    return answers;
  }
}
