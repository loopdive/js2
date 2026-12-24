// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8531) Which code can allocate. A loop that cannot has no memory to give back and pays nothing.

import { walkInstructionDag } from "../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../../wasm/physical/validate-module.js";
import type { DeclaredTypes } from "./declared-types.js";

export class AllocatingCode {
  readonly #program: PhysicalModuleStorage<NeutralInstr>;
  readonly #types: DeclaredTypes;
  readonly #functions = new Set<number>();

  constructor(program: PhysicalModuleStorage<NeutralInstr>, types: DeclaredTypes) {
    this.#program = program;
    this.#types = types;
    const callers = program.functions.map((): number[] => []);
    const pending: number[] = [];
    program.functions.forEach(({ body }, index) => {
      const { allocates, callees } = this.#look(body);
      if (allocates) pending.push(index);
      for (const callee of callees) callers[callee]!.push(index);
    });
    for (let index = pending.pop(); index !== undefined; index = pending.pop()) {
      if (this.#functions.has(index)) continue;
      this.#functions.add(index);
      pending.push(...callers[index]!);
    }
  }

  has(code: readonly NeutralInstr[]): boolean {
    const { allocates, callees } = this.#look(code);
    return allocates || [...callees].some((callee) => this.#functions.has(callee));
  }

  /**
   * A call of a function value may reach any function. A number or a boolean is no object here. What an argument keeps
   * is not given back before the argument, and a loop that makes the argument allocates anyway.
   */
  #look(code: readonly NeutralInstr[]): { allocates: boolean; callees: ReadonlySet<number> } {
    let allocates = false;
    const callees = new Set<number>();
    walkInstructionDag(code, (instr) => {
      if (instr.op === "call" && instr.keptByArgument) return;
      if (instr.op === "call" || instr.op === "return_call")
        callees.add(physicalFunctionIndex(this.#program, instr.funcIdx));
      else if (instr.op === "record.new") allocates ||= this.#types.primitive(instr.type) === undefined;
      else allocates ||= /^(?:sequence\.new|function\.(?:tail_)?call$)/.test(instr.op);
    });
    return { allocates, callees };
  }
}
