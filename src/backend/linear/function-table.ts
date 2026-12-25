// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8405) Functions as values. A function value is its slot in the module's one table. Slot 0 stays empty, so a call
// through null traps. The slots are sorted by type number: the functions of a type are one interval.

import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import { walkInstructionDag } from "../../wasm/model/instruction-walk.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../../wasm/physical/validate-module.js";
import type { DeclaredTypes } from "./declared-types.js";
import { i32 } from "./emit.js";

export interface FunctionValue {
  readonly index: number;
  readonly slot: number;
  /** Its declared type. */
  readonly type: number;
}

export class FunctionTable {
  readonly #program: PhysicalModuleStorage<NeutralInstr>;
  readonly #types: DeclaredTypes;
  /** The function index in every slot from 1. */
  readonly #functions: readonly number[];
  readonly #slots: ReadonlyMap<number, number>;

  constructor(program: PhysicalModuleStorage<NeutralInstr>, types: DeclaredTypes) {
    this.#program = program;
    this.#types = types;
    const used = new Set<number>();
    for (const body of [...program.functions.map((fn) => fn.body), ...program.globals.map((global) => global.init)])
      walkInstructionDag(body, (instr) => {
        if (instr.op === "function.value") used.add(physicalFunctionIndex(program, instr.function));
      });
    this.#functions = [...used].sort((a, b) => this.#number(a) - this.#number(b) || a - b);
    this.#slots = new Map(this.#functions.map((index, position) => [index, position + 1]));
  }

  #type(index: number): number {
    return this.#program.functions[index]!.typeIdx;
  }
  #number(index: number): number {
    return this.#types.range(this.#type(index)).first;
  }

  has(index: number): boolean {
    return this.#slots.has(index);
  }
  /** The function in a slot. */
  at(slot: number): FunctionValue {
    const index = this.#functions[slot - 1]!;
    return { index, slot, type: this.#type(index) };
  }
  /** The value of a function. */
  value(handle: number): FunctionValue {
    const index = physicalFunctionIndex(this.#program, handle);
    return this.at(this.#slots.get(index)!);
  }
  /** The slots of the functions that are of `type`. */
  slots(type: number): { readonly first: number; readonly count: number } {
    const number = this.#types.range(type).first;
    const members = this.#functions.filter((index) => this.#number(index) === number);
    return { first: members.length ? this.#slots.get(members[0]!)! : 0, count: members.length };
  }

  /** The table and its content. Without a function value there is still slot 0: a call through null needs it. */
  resources(): Pick<PhysicalModuleStorage, "tables" | "elements" | "declaredFuncRefs"> {
    const funcIndices = [...this.#functions];
    return {
      tables: [{ elementType: "funcref", min: funcIndices.length + 1 }],
      elements: funcIndices.length ? [{ tableIdx: 0, offset: [i32(1)], funcIndices }] : [],
      // Only `ref.func` needs a declaration.
      declaredFuncRefs: [],
    };
  }
}
