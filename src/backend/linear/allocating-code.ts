// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8531) Which code can allocate. A loop that cannot has no memory to give back and pays nothing. For its callers a tidy
// function (`tidy-functions.ts`) does not allocate: it gives its memory back itself.

import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import { CallGraph, type FunctionSet, mayReach } from "./call-graph.js";
import { type CodeFacts, factsOf } from "./code-facts.js";
import type { DeclaredTypes } from "./declared-types.js";

export class AllocatingCode {
  readonly #calls: CallGraph;
  readonly #functions: FunctionSet;
  readonly #allCalls: CallGraph;
  /** The functions that need memory, tidy ones too. */
  readonly #making: FunctionSet;

  constructor(
    program: PhysicalModuleStorage<NeutralInstr>,
    private readonly types: DeclaredTypes,
    calls: CallGraph,
    tidy: ReadonlySet<number>,
  ) {
    this.#calls = new CallGraph(program, false);
    this.#allCalls = calls;
    const allocates = (facts: CodeFacts): boolean => this.#allocates(facts);
    this.#functions = this.#calls.reachingWhere(allocates, tidy);
    this.#making = calls.reachingWhere(allocates);
  }

  has(code: readonly NeutralInstr[]): boolean {
    return this.#allocates(factsOf(code)) || mayReach(this.#calls.calls(code), this.#functions);
  }

  /** Whether `code` needs no memory at all, not even some that it gives back itself. */
  makesNothing(code: readonly NeutralInstr[]): boolean {
    return !this.#allocates(factsOf(code)) && !mayReach(this.#allCalls.calls(code), this.#making);
  }

  /** Whether anything allocates, and by their places, which of the functions at `indices` do. */
  answers(indices: readonly number[]): readonly unknown[] {
    return [this.#functions.isEmpty, indices.flatMap((index, place) => (this.#functions.has(index) ? [place] : []))];
  }

  /**
   * A number or a boolean is no object here. What an argument keeps is not given back before the argument, and a loop
   * that makes the argument allocates anyway: the calls of the graph leave it out.
   */
  #allocates({ newSequences, newRecords }: CodeFacts): boolean {
    return newSequences.size > 0 || [...newRecords].some((type) => this.types.primitive(type) === undefined);
  }
}
