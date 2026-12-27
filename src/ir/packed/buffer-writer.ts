// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { NONE, type PackedFunction } from "./packed-function.js";

/** (#9908) Links instructions to a buffer, one behind the other. */
export class BufferWriter {
  /** Where the buffer starts; `NONE` as long as it is empty. */
  first = NONE;
  #last = NONE;

  constructor(private readonly packed: PackedFunction) {}

  /** Puts `instr` at the end. What followed it before does not come along. */
  add(instr: number): void {
    const { next } = this.packed;
    next[instr] = NONE;
    if (this.#last === NONE) this.first = instr;
    else next[this.#last] = instr;
    this.#last = instr;
  }
}
