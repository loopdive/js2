// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// What the calls of a piece of code may lead to. A call of a function value may reach every function.

import { rememberedByCode } from "../../wasm/model/code-answers.js";
import { walkInstructionDag } from "../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../../wasm/physical/validate-module.js";

type DirectCall = Extract<NeutralInstr, { op: "call" }>;

const callsIn = rememberedByCode((code: readonly NeutralInstr[]) => {
  const direct: (DirectCall | Extract<NeutralInstr, { op: "return_call" }>)[] = [];
  let any = false;
  walkInstructionDag(code, (instr) => {
    if (instr.op === "call" || instr.op === "return_call") direct.push(instr);
    else any ||= instr.op === "function.call" || instr.op === "function.tail_call";
  });
  return { direct, any };
});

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
  readonly #program: PhysicalModuleStorage<NeutralInstr>;
  readonly #callers: readonly number[][];
  /** The functions that call a function value. */
  readonly #callingAny: readonly number[];
  readonly #follows: (call: DirectCall) => boolean;

  /** `follows` tells the calls that count, by default all. */
  constructor(program: PhysicalModuleStorage<NeutralInstr>, follows: (call: DirectCall) => boolean = () => true) {
    this.#program = program;
    this.#follows = follows;
    this.#callers = program.functions.map(() => []);
    this.#callingAny = program.functions.flatMap(({ body }, index) => {
      const { functions, any } = this.calls(body);
      for (const callee of functions) this.#callers[callee]!.push(index);
      return any ? [index] : [];
    });
  }

  /** The calls that stand in `code` itself. */
  calls(code: readonly NeutralInstr[]): Calls {
    const { direct, any } = callsIn(code);
    const followed = direct.filter((instr) => instr.op === "return_call" || this.#follows(instr));
    return { functions: new Set(followed.map(({ funcIdx }) => physicalFunctionIndex(this.#program, funcIdx))), any };
  }

  /** The functions whose code names the one at `index` in a call. */
  callersOf(index: number): readonly number[] {
    return this.#callers[index]!;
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
