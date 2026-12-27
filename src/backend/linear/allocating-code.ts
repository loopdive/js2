// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8531) Which code can allocate. A loop that cannot has no memory to give back and pays nothing. For its callers a tidy
// function (`tidy-functions.ts`) does not allocate: it gives its memory back itself.

import { rememberedByCode } from "../../wasm/model/code-answers.js";
import { walkInstructionDag } from "../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import { CallGraph, type FunctionSet, mayReach } from "./call-graph.js";
import type { DeclaredTypes } from "./declared-types.js";

/** (#9466) All of it goes, or (#10017) what is still in use stays, once the heap has grown enough. */
export type MemoryAtEnd = "gives back" | "collects";

/** Whether `code` makes sequences, and the types of the records it makes. */
const newIn = rememberedByCode((code: readonly NeutralInstr[]) => {
  const records = new Set<number>();
  let sequences = false;
  walkInstructionDag(code, (instr) => {
    if (instr.op === "record.new") records.add(instr.type);
    else sequences ||= instr.op.startsWith("sequence.new");
  });
  return { sequences, records: [...records] };
});

export class AllocatingCode {
  readonly #types: DeclaredTypes;
  readonly #calls: CallGraph;
  readonly #functions: FunctionSet;
  readonly #tidy: ReadonlySet<number>;
  readonly #recursive: ReadonlySet<number>;

  constructor(
    program: PhysicalModuleStorage<NeutralInstr>,
    types: DeclaredTypes,
    tidy: ReadonlySet<number>,
    recursive: ReadonlySet<number>,
  ) {
    this.#types = types;
    this.#tidy = tidy;
    this.#recursive = recursive;
    this.#calls = new CallGraph(program, ({ keptByArgument }) => !keptByArgument);
    this.#functions = this.#calls.reaching(
      program.functions.flatMap(({ body }, index) => (this.#allocates(body) ? [index] : [])),
      tidy,
    );
  }

  has(code: readonly NeutralInstr[]): boolean {
    return this.#allocates(code) || mayReach(this.#calls.calls(code), this.#functions);
  }

  /** What the function at `index` does with the memory it allocated: nothing where it has none, or leaves it to others. */
  atEnd(index: number, code: readonly NeutralInstr[]): MemoryAtEnd | undefined {
    const atEnd = this.#tidy.has(index) ? "gives back" : this.#recursive.has(index) ? "collects" : undefined;
    return atEnd && this.has(code) ? atEnd : undefined;
  }

  /** Whether anything allocates, and what the code of the functions at `indices` asks about each of them, by its place among them. */
  answers(indices: readonly number[]): readonly unknown[] {
    const sets = [this.#functions, this.#tidy, this.#recursive];
    return [
      this.#functions.isEmpty,
      ...sets.map((set) => indices.flatMap((index, place) => (set.has(index) ? [place] : []))),
    ];
  }

  /**
   * A number or a boolean is no object here. What an argument keeps is not given back before the argument, and a loop
   * that makes the argument allocates anyway: the calls of the graph leave it out.
   */
  #allocates(code: readonly NeutralInstr[]): boolean {
    const { sequences, records } = newIn(code);
    return sequences || records.some((type) => this.#types.primitive(type) === undefined);
  }
}
