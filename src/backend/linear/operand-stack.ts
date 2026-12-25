// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The operand stack of one instruction sequence during lowering. Managed Wasm converts a record reference to `anyref`
// implicitly, wherever a supertype is expected; in linear memory that conversion is code. Each operand therefore keeps
// the place directly behind its producer open, and the consumer that finds out which type is needed fills it.

import { atPosition, type Instr, type SourcePos, type ValType } from "../../wasm/model/instructions.js";
import type { Known } from "./known.js";
import { NOTHING, type Outcome, type Read } from "./local-facts.js";

export interface Operand {
  type: ValType;
  /** Code that runs directly behind the producer. */
  readonly behind: Instr[];
  /** What was known where it was produced. Code in `behind` runs there, so what is learned later does not count. */
  known: Known;
  /** The variable that holds the same reference. */
  readonly of?: Read;
  /** What follows from the operand as a condition. */
  readonly outcome: Outcome;
}
/** What is proven about an operand, beyond its type. */
export type Proof = Partial<Pick<Operand, "known" | "of" | "outcome">>;

export class OperandStack {
  readonly #operands: Operand[] = [];
  readonly #chunks: Instr[][] = [[]];

  /** Where the instruction being lowered comes from. */
  position: SourcePos | undefined;

  emit(code: readonly Instr[]): void {
    this.#chunks.at(-1)!.push(...code.map((instr) => atPosition(instr, this.position)));
  }
  push(type: ValType, { known = {}, of, outcome = NOTHING }: Proof = {}): void {
    const behind: Instr[] = [];
    this.#operands.push({ type, behind, known, of, outcome });
    this.#chunks.push(behind, []);
  }
  peek(): Operand {
    return this.#operands.at(-1) ?? underflow();
  }
  pop(): Operand {
    return this.#operands.pop() ?? underflow();
  }
  finish(): Instr[] {
    return this.#chunks.flat();
  }
}

function underflow(): never {
  throw new Error("linear backend: an instruction finds no operand");
}
