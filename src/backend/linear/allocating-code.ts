// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8531) Which code can allocate. A loop that cannot has no memory to give back and pays nothing.

import { walkInstructionDag } from "../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import { type CallGraph, mayReach } from "./call-graph.js";
import type { DeclaredTypes } from "./declared-types.js";

export class AllocatingCode {
  readonly #types: DeclaredTypes;
  readonly #calls: CallGraph;
  readonly #functions: ReadonlySet<number>;

  constructor(program: PhysicalModuleStorage<NeutralInstr>, types: DeclaredTypes, calls: CallGraph) {
    this.#types = types;
    this.#calls = calls;
    this.#functions = calls.reaching(
      program.functions.flatMap(({ body }, index) => (this.#allocates(body) ? [index] : [])),
    );
  }

  has(code: readonly NeutralInstr[]): boolean {
    return this.#allocates(code) || mayReach(this.#calls.calls(code), this.#functions);
  }

  /** A number or a boolean is no object here. */
  #allocates(code: readonly NeutralInstr[]): boolean {
    let allocates = false;
    walkInstructionDag(code, (instr) => {
      if (instr.op === "record.new") allocates ||= this.#types.primitive(instr.type) === undefined;
      else allocates ||= instr.op.startsWith("sequence.new");
    });
    return allocates;
  }
}
