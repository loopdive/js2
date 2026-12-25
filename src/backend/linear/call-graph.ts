// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The direct calls between the functions of a program. A call of a function value is not among them: it may reach any.

import { walkInstructionDag } from "../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../../wasm/physical/validate-module.js";

export class CallGraph {
  readonly #program: PhysicalModuleStorage<NeutralInstr>;
  readonly #callers: readonly number[][];

  constructor(program: PhysicalModuleStorage<NeutralInstr>) {
    this.#program = program;
    this.#callers = program.functions.map(() => []);
    program.functions.forEach(({ body }, index) => {
      for (const callee of this.callees(body)) this.#callers[callee]!.push(index);
    });
  }

  callees(code: readonly NeutralInstr[]): ReadonlySet<number> {
    const callees = new Set<number>();
    walkInstructionDag(code, (instr) => {
      if (instr.op === "call" || instr.op === "return_call")
        callees.add(physicalFunctionIndex(this.#program, instr.funcIdx));
    });
    return callees;
  }

  /** The `functions` and every function whose calls lead to one of them. */
  reaching(functions: Iterable<number>): ReadonlySet<number> {
    const reaching = new Set<number>();
    const pending = [...functions];
    for (let index = pending.pop(); index !== undefined; index = pending.pop()) {
      if (reaching.has(index)) continue;
      reaching.add(index);
      pending.push(...this.#callers[index]!);
    }
    return reaching;
  }
}
