// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8531) Which code can allocate. A loop that cannot has no memory to give back and pays nothing. For its callers a tidy
// function (`tidy-functions.ts`) does not allocate: it gives its memory back itself.

import { someInstruction } from "../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import { CallGraph, type FunctionSet, mayReach } from "./call-graph.js";
import type { DeclaredTypes } from "./declared-types.js";

export class AllocatingCode {
  readonly #types: DeclaredTypes;
  readonly #calls: CallGraph;
  readonly #functions: FunctionSet;
  readonly #tidy: ReadonlySet<number>;

  constructor(program: PhysicalModuleStorage<NeutralInstr>, types: DeclaredTypes, tidy: ReadonlySet<number>) {
    this.#types = types;
    this.#tidy = tidy;
    this.#calls = new CallGraph(program, ({ keptByArgument }) => !keptByArgument);
    this.#functions = this.#calls.reaching(
      program.functions.flatMap(({ body }, index) => (this.#allocates(body) ? [index] : [])),
      tidy,
    );
  }

  has(code: readonly NeutralInstr[]): boolean {
    return this.#allocates(code) || mayReach(this.#calls.calls(code), this.#functions);
  }

  /** Whether the tidy function at `index` has something to give back. */
  givesBack(index: number, code: readonly NeutralInstr[]): boolean {
    return this.#tidy.has(index) && this.has(code);
  }

  /**
   * A number or a boolean is no object here. What an argument keeps is not given back before the argument, and a loop
   * that makes the argument allocates anyway: the calls of the graph leave it out.
   */
  #allocates(code: readonly NeutralInstr[]): boolean {
    return someInstruction(code, (instr) =>
      instr.op === "record.new" ? this.#types.primitive(instr.type) === undefined : instr.op.startsWith("sequence.new"),
    );
  }
}
