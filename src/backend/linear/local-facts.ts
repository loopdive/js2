// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8445) What a function has proven about its variables where control stands. Runtime bodies test a reference and then
// cast it, often several times in a row; V8 removes the repeated casts of a WasmGC module, but sees only loads and
// compares in linear memory. An object never changes its type, so a fact ends only where the variable is assigned.

import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import type { Instr } from "../../wasm/model/instructions.js";
import { walkInstructionDag } from "../../wasm/model/instruction-walk.js";

/** What is known of a reference: it is not null; if it is not null, it is of `type`. */
export interface Known {
  readonly nonNull?: boolean;
  readonly type?: number;
}
/** A variable as it was when it was read; a later assignment makes another variable of it. */
export interface Read {
  readonly local: number;
  readonly version: number;
}
export interface Fact {
  readonly of: Read;
  readonly known: Known;
}
/** What follows from the outcome of a condition. */
export interface Outcome {
  readonly whenTrue: readonly Fact[];
  readonly whenFalse: readonly Fact[];
}
/** The facts at one point; `undefined` where control does not get. */
export type State = ReadonlyMap<number, Known> | undefined;

/** Where control does not get, everything holds. */
const UNREACHABLE: Known = { nonNull: true };

export class LocalFacts {
  readonly #neverNull: (local: number) => boolean;
  #state: Map<number, Known> | undefined = new Map();
  readonly #versions = new Map<number, number>();

  /** `neverNull` names the variables whose declared type has no null. */
  constructor(neverNull: (local: number) => boolean) {
    this.#neverNull = neverNull;
  }

  read(local: number): Read {
    return { local, version: this.#versions.get(local) ?? 0 };
  }
  known(local: number): Known {
    return this.#state ? (this.#state.get(local) ?? {}) : UNREACHABLE;
  }
  assign(local: number, known: Known): void {
    this.#versions.set(local, (this.#versions.get(local) ?? 0) + 1);
    this.#state?.delete(local);
    this.learn([{ of: this.read(local), known }]);
  }
  learn(facts: readonly Fact[]): void {
    for (const { of, known } of facts) {
      if (!this.#state || of.version !== this.read(of.local).version) continue;
      const before = this.known(of.local);
      this.#state.set(of.local, { nonNull: known.nonNull || before.nonNull, type: known.type ?? before.type });
    }
  }

  snapshot(): State {
    return this.#state && new Map(this.#state);
  }
  /** Control goes on with `state`. */
  resume(state: State): void {
    this.#state = state && new Map(state);
  }
  /** Control goes on from any of `states`: only what holds in each of them is known. */
  join(states: readonly State[]): void {
    const [first, ...others] = states.filter((state) => state !== undefined);
    this.resume(first);
    for (const [local, known] of first ?? []) {
      const all = others.map((state) => state.get(local) ?? {});
      this.#state!.set(local, {
        nonNull: known.nonNull && all.every((other) => other.nonNull),
        type: all.every((other) => other.type === known.type) ? known.type : undefined,
      });
    }
  }
  /** Control may come back here after `body`, or leave it anywhere. A variable that is never null stays set. */
  forgetAssigned(body: readonly NeutralInstr[]): void {
    walkInstructionDag(body as Instr[], (instr) => {
      if (instr.op !== "local.set" && instr.op !== "local.tee") return;
      const nonNull = this.known(instr.index).nonNull && this.#neverNull(instr.index);
      this.#state?.set(instr.index, { nonNull });
    });
  }
}

/** What follows from an i32 operation, given what follows from its operands, in any order. */
export function outcomeOf(op: string, operands: readonly Outcome[]): Outcome {
  const whenTrue = operands.flatMap((operand) => operand.whenTrue);
  const whenFalse = operands.flatMap((operand) => operand.whenFalse);
  if (op === "i32.eqz") return { whenTrue: whenFalse, whenFalse: whenTrue };
  if (op === "i32.and") return { whenTrue, whenFalse: [] };
  if (op === "i32.or") return { whenTrue: [], whenFalse };
  return NOTHING;
}
export const NOTHING: Outcome = { whenTrue: [], whenFalse: [] };
