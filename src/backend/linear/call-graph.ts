// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// What the calls of a piece of code may lead to. A call of a function value may reach every function.

import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../../wasm/physical/validate-module.js";
import { type CodeFacts, factsOf } from "./code-facts.js";

export interface Calls {
  readonly functions: ReadonlySet<number>;
  /** It calls a function value. */
  readonly any: boolean;
}

/** Functions by their index, a bit for each: a large program asks for thousands of such sets. */
export class FunctionSet {
  readonly #bits: Uint32Array;
  #isEmpty = true;

  constructor(functions: number) {
    this.#bits = new Uint32Array(Math.ceil(functions / 32));
  }
  get isEmpty(): boolean {
    return this.#isEmpty;
  }
  has(index: number): boolean {
    return (this.#bits[index >>> 5]! & (1 << (index & 31))) !== 0;
  }
  add(index: number): void {
    this.#bits[index >>> 5]! |= 1 << (index & 31);
    this.#isEmpty = false;
  }
}

export class CallGraph {
  readonly #callers: readonly number[][];
  /** The functions that call a function value. */
  readonly #callingAny: readonly number[];

  /** `followsKept`: whether the calls count whose result an argument keeps (#9133). */
  constructor(
    private readonly program: PhysicalModuleStorage<NeutralInstr>,
    private readonly followsKept = true,
  ) {
    this.#callers = program.functions.map(() => []);
    this.#callingAny = program.functions.flatMap(({ body }, index) => {
      const { functions, any } = this.calls(body);
      for (const callee of functions) this.#callers[callee]!.push(index);
      return any ? [index] : [];
    });
  }

  /** The functions whose code names the one at `index` in a call. */
  callers(index: number): readonly number[] {
    return this.#callers[index]!;
  }

  /** The calls that stand in `code` itself. */
  calls(code: readonly NeutralInstr[]): Calls {
    const { calls, keptCalls, callsValue } = factsOf(code);
    const followed = this.followsKept ? [...calls, ...keptCalls] : [...calls];
    return {
      functions: new Set(followed.map((callee) => physicalFunctionIndex(this.program, callee))),
      any: callsValue,
    };
  }

  /** What {@link reaching} answers for the functions whose code `test` holds for. */
  reachingWhere(test: (facts: CodeFacts) => boolean, except?: ReadonlySet<number>): FunctionSet {
    const targets = this.program.functions.flatMap(({ body }, index) => (test(factsOf(body)) ? [index] : []));
    return this.reaching(targets, except);
  }

  /** The `targets` and every function whose calls may lead to one of them. None of `except` is one, nor leads to one. */
  reaching(targets: readonly number[], except: ReadonlySet<number> = new Set()): FunctionSet {
    const reaching = new FunctionSet(this.#callers.length);
    const pending = targets.length ? [...targets, ...this.#callingAny] : [];
    for (let index = pending.pop(); index !== undefined; index = pending.pop()) {
      if (reaching.has(index) || except.has(index)) continue;
      reaching.add(index);
      pending.push(...this.#callers[index]!);
    }
    return reaching;
  }
}

/** Whether one of the calls may lead to what `reaching` was asked for. */
export function mayReach({ functions, any }: Calls, reaching: FunctionSet): boolean {
  return any ? !reaching.isEmpty : [...functions].some((callee) => reaching.has(callee));
}
