// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { replaceChildren } from "../model/instruction-walk.js";
import { SOURCE_POS } from "../model/instructions.js";
import type { LoweredInstr } from "../model/neutral-instructions.js";

const NO_CODE = () => [];

/**
 * What two words cannot say of an instruction, such as a block type or catch clauses: the instruction with empty nested
 * lists and without its position, each different one once. It is plain data, and few: another thread can have a copy.
 */
export class FixedParts {
  readonly #parts: LoweredInstr[] = [];
  readonly #numbers = new Map<string, number>();

  at(number: number): LoweredInstr {
    return this.#parts[number]!;
  }

  numberOf(instr: LoweredInstr): number {
    const { [SOURCE_POS]: _, ...part } = replaceChildren(instr, NO_CODE);
    const key = JSON.stringify(part);
    let number = this.#numbers.get(key);
    if (number === undefined) this.#numbers.set(key, (number = this.#parts.push(part as LoweredInstr) - 1));
    return number;
  }
}
