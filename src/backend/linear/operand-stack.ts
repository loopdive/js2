// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The operand stack of one instruction sequence during lowering. Managed Wasm converts a record reference to `anyref`
// implicitly, wherever a supertype is expected; in linear memory that conversion is code. Each operand therefore keeps
// the place directly behind its producer open, and the consumer that finds out which type is needed fills it.

import type { Instr, ValType } from "../../wasm/model/instructions.js";

export interface Operand {
  type: ValType;
  /** Code that runs directly behind the producer. */
  readonly behind: Instr[];
}

export class OperandStack {
  readonly #operands: Operand[] = [];
  readonly #chunks: Instr[][] = [[]];

  emit(code: readonly Instr[]): void {
    this.#chunks.at(-1)!.push(...code);
  }
  push(type: ValType): void {
    const behind: Instr[] = [];
    this.#operands.push({ type, behind });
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
