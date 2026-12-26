// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8531) Which code can allocate. A loop that cannot has no memory to give back and pays nothing.
//
// (#9466) What a function allocates dies when it returns, if neither it nor a function it calls puts a reference anywhere
// but into a new object, and it returns none. Such a function gives its memory back itself, so for its callers it does not
// allocate. An exception would leave the function without that, so none may pass through it.

import { someInstruction } from "../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import { CallGraph, mayReach } from "./call-graph.js";
import type { DeclaredTypes } from "./declared-types.js";
import { storesIn } from "./kept-objects.js";

/** Control may leave without coming to the end of the function, or go on after a region was left that way. */
const PASSING_THE_END: ReadonlySet<NeutralInstr["op"]> = new Set([
  "throw",
  "try_table",
  "return_call",
  "function.tail_call",
]);

export class AllocatingCode {
  readonly #types: DeclaredTypes;
  readonly #calls: CallGraph;
  readonly #functions: ReadonlySet<number>;
  /** Those that give back what they allocate. */
  readonly #tidy: ReadonlySet<number>;

  /** `nested`: the host may call the program while a function runs, and keep what that call allocates. */
  constructor(
    program: PhysicalModuleStorage<NeutralInstr>,
    types: DeclaredTypes,
    calls: CallGraph,
    { nested }: { readonly nested: boolean },
  ) {
    this.#types = types;
    this.#calls = new CallGraph(program, ({ keptByArgument }) => !keptByArgument);
    const indices = program.functions.map((_, index) => index);
    const having = (test: (code: readonly NeutralInstr[]) => boolean): number[] =>
      indices.filter((index) => test(program.functions[index]!.body));
    const leaves = calls.reaching(
      having(
        (code) =>
          someInstruction(code, ({ op }) => PASSING_THE_END.has(op)) ||
          storesIn(code, program, types).some(({ creates }) => !creates),
      ),
    );
    const returnsReference = (index: number): boolean =>
      types.signature(program.functions[index]!.typeIdx).results.some((type) => types.isReference(type));
    this.#tidy = new Set(nested ? [] : indices.filter((index) => !leaves.has(index) && !returnsReference(index)));
    this.#functions = this.#calls.reaching(
      having((code) => this.#allocates(code)),
      this.#tidy,
    );
  }

  has(code: readonly NeutralInstr[]): boolean {
    return this.#allocates(code) || mayReach(this.#calls.calls(code), this.#functions);
  }
  /** Whether the function at `index` allocates, and gives all of it back when it returns. */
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
